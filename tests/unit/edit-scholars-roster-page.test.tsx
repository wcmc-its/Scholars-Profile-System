/**
 * `app/edit/profiles/page.tsx` — the Profiles roster page (#160 UI follow-up;
 * merged with the former standalone Data Quality dashboard, then split again
 * so COI moved to its own page, see `lib/api/data-quality.ts` and
 * `app/edit/coi/page.tsx`). Route-level authorization + query-wiring tests.
 * Mocks the boundary deps and uses the real `requireSuperuserGet` (so the
 * denial log line is exercised) and the real `loadDataQualityScope` /
 * `isEmptyScope` (so the B3 unit-scope resolution is exercised against a
 * stubbed `db.read`), mirroring the `/edit/scholar/[cwid]` page test.
 */
import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const {
  mockGetEditSession,
  mockLoadDataQualityRoster,
  mockLoadDataQualityFacets,
  mockRedirect,
  mockRoster,
  mockForbidden,
  mockUnitAdminFindMany,
  mockDivisionFindMany,
} = vi.hoisted(() => ({
  mockGetEditSession: vi.fn(),
  mockLoadDataQualityRoster: vi.fn(),
  mockLoadDataQualityFacets: vi.fn(),
  mockUnitAdminFindMany: vi.fn(),
  mockDivisionFindMany: vi.fn(),
  mockRedirect: vi.fn((url: string) => {
    throw new Error(`__REDIRECT__:${url}`);
  }),
  mockRoster: vi.fn(() => null),
  mockForbidden: vi.fn(() => null),
}));

vi.mock("next/navigation", () => ({ redirect: mockRedirect }));
vi.mock("@/lib/auth/effective-identity", () => ({
  getEffectiveEditSession: mockGetEditSession,
  impersonationEnabled: () => false,
}));
vi.mock("@/lib/api/data-quality", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/api/data-quality")>();
  return {
    ...actual, // keep the real parseDataQualityParams so param threading is exercised
    loadDataQualityRoster: mockLoadDataQualityRoster,
    loadDataQualityFacets: mockLoadDataQualityFacets,
  };
});
vi.mock("@/components/edit/profiles-roster", () => ({ ProfilesRoster: mockRoster }));
vi.mock("@/components/edit/forbidden-edit-page", () => ({ ForbiddenEditPage: mockForbidden }));
// The real ProfilesRoster (rendered directly in the block below) mounts the
// client filter sidebar, which uses next/navigation's useRouter — stub it out,
// those tests target row rendering, not the filter island.
vi.mock("@/components/edit/profiles-filters", () => ({
  ProfilesFilters: () => null,
  ProfilesFiltersSheet: () => null,
  ProfilesSearch: () => null,
}));
// For the component-render test below: render `next/link` as a plain anchor and
// stub the roster's child components so the real ProfilesRoster renders without
// pulling client-only machinery.
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/components/edit/admin-subnav", () => ({ AdminSubnav: () => null }));
vi.mock("@/components/edit/view-as-button", () => ({
  ViewAsButton: ({ targetCwid }: { targetCwid: string }) => (
    <button data-testid={`view-as-${targetCwid}`}>View as</button>
  ),
}));
vi.mock("@/lib/db", () => ({
  db: {
    read: {
      scholar: { findUnique: vi.fn().mockResolvedValue(null) },
      // B3 — the page resolves the viewer's unit scope on every GET via the real
      // `loadDataQualityScope`, so the grant + cascade reads must be stubbed.
      // Default: no grants (a plain scholar), which each test overrides.
      unitAdmin: { findMany: mockUnitAdminFindMany },
      division: { findMany: mockDivisionFindMany },
    },
    write: {},
  },
}));

import EditScholarsPage from "@/app/edit/profiles/page";

type El = { type: unknown; props: Record<string, unknown> };
const asEl = (v: unknown) => v as El;
const sp = (o: Record<string, string> = {}) => Promise.resolve(o);

const ADMIN = { cwid: "adm001", isSuperuser: true };
const SELF = { cwid: "self01", isSuperuser: false };
/** A unit Owner/Curator: no global role, admitted only by their grants (B3). */
const CURATOR = { cwid: "cur001", isSuperuser: false, isCommsSteward: false };

/** A minimal, fully-shaped `DataQualityEntry` fixture. */
const ENTRY = {
  cwid: "abc1",
  slug: "abc",
  name: "A",
  title: null,
  unit: null,
  roleCategory: null,
  isChair: false,
  isChief: false,
  leadership: null,
  leadershipTier: 3,
  isVisible: true,
  headshot: "unknown" as const,
  headshotCheckedAt: null,
  hasOverview: false,
  overviewUpdatedAt: null,
  overviewState: "never" as const,
  pendingCoiHigh: 0,
  pendingCoiMedium: 0,
  prominence: 1.0,
  editHref: "/edit/scholar/abc1",
};

const COUNTS = { inScope: 0, missingHeadshot: 0, missingOverview: 0, withCoi: 0 };

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  mockLoadDataQualityRoster.mockResolvedValue({ entries: [], total: 0, counts: COUNTS });
  mockLoadDataQualityFacets.mockResolvedValue({ roleCategories: [], departments: [], centers: [], institutions: [] });
  // Default: the viewer holds no unit grants → empty scope → Forbidden unless
  // they are a superuser / comms_steward.
  mockUnitAdminFindMany.mockResolvedValue([]);
  mockDivisionFindMany.mockResolvedValue([]);
});

afterEach(() => vi.unstubAllEnvs());

describe("/edit/profiles — authorization", () => {
  it("signed-out → SAML redirect with ?return=/edit/profiles", async () => {
    mockGetEditSession.mockResolvedValue(null);
    await expect(EditScholarsPage({ searchParams: sp() })).rejects.toThrow(
      "__REDIRECT__:/api/auth/saml/login?return=/edit/profiles",
    );
    expect(mockLoadDataQualityRoster).not.toHaveBeenCalled();
  });

  it("signed-in non-superuser with an empty scope → ForbiddenEditPage inside ConsoleShell, no roster query", async () => {
    mockGetEditSession.mockResolvedValue(SELF);
    const result = asEl(await EditScholarsPage({ searchParams: sp() }));
    // B8 — the denial branch is wrapped in the same ConsoleShell the success
    // path uses, so the top-level element is the shell and ForbiddenEditPage
    // is its child, not the return value itself.
    expect(asEl(result.props.children).type).toBe(mockForbidden);
    expect(mockLoadDataQualityRoster).not.toHaveBeenCalled();
    // requireSuperuserGet emits the denial line.
    expect(console.warn).toHaveBeenCalled();
  });

  // B3 — the org-unit-admin tier. Before this the roster was superuser/steward
  // only, so a department curator had no way to FIND the scholars they were
  // already authorized to edit (Amendment 4 grants them the per-scholar editor).
  it("unit Owner/Curator → admitted, and the query is SCOPE-FILTERED to their units", async () => {
    mockGetEditSession.mockResolvedValue(CURATOR);
    mockUnitAdminFindMany.mockResolvedValue([
      { entityType: "department", entityId: "DEPT1" },
      { entityType: "center", entityId: "CTR1" },
    ]);
    // The dept→division cascade: managing a department reaches its divisions.
    mockDivisionFindMany.mockResolvedValue([{ code: "DIV1" }, { code: "DIV2" }]);

    const result = asEl(await EditScholarsPage({ searchParams: sp() }));
    expect(result.type).not.toBe(mockForbidden);

    const [opts] = mockLoadDataQualityRoster.mock.calls[0];
    const scope = opts.scope as { all: boolean; unitCodes: string[]; centerCodes: string[] };
    expect(scope.all).toBe(false);
    expect(scope.unitCodes.sort()).toEqual(["DEPT1", "DIV1", "DIV2"]);
    expect(scope.centerCodes).toEqual(["CTR1"]);
  });

  it("a superuser is NOT scope-filtered (sees everyone, as before)", async () => {
    mockGetEditSession.mockResolvedValue(ADMIN);
    await EditScholarsPage({ searchParams: sp() });
    const [opts] = mockLoadDataQualityRoster.mock.calls[0];
    expect(opts.scope).toEqual({ all: true });
  });

  it("narrows the org-unit filter dropdowns to the curator's own scope", async () => {
    mockGetEditSession.mockResolvedValue(CURATOR);
    mockUnitAdminFindMany.mockResolvedValue([{ entityType: "department", entityId: "DEPT1" }]);
    mockDivisionFindMany.mockResolvedValue([{ code: "DIV1" }]);
    mockLoadDataQualityFacets.mockResolvedValue({
      roleCategories: [{ value: "full_time_faculty", label: "Full-time faculty", count: 5 }],
      departments: [
        {
          value: "dept:DEPT1",
          label: "Mine",
          count: 3,
          divisions: [{ value: "div:DIV1", label: "Mine div (Mine)", count: 2 }],
        },
        {
          value: "dept:DEPT9",
          label: "Theirs",
          count: 4,
          divisions: [{ value: "div:DIV9", label: "Theirs div (Theirs)", count: 1 }],
        },
      ],
      centers: [{ value: "center:CTR9", label: "Not mine", count: 1 }],
      institutions: [{ value: "inst:HSS", label: "Hospital for Special Surgery", count: 3 }],
    });

    const result = asEl(await EditScholarsPage({ searchParams: sp() }));
    const roster = asEl(result.props.children);
    const facets = roster.props.facets as {
      departments: Array<{ value: string; divisions: unknown[] }>;
      centers: unknown[];
      institutions: unknown[];
      roleCategories: unknown[];
    };
    expect(facets.departments).toEqual([
      {
        value: "dept:DEPT1",
        label: "Mine",
        count: 3,
        divisions: [{ value: "div:DIV1", label: "Mine div (Mine)", count: 2 }],
      },
    ]);
    expect(facets.centers).toEqual([]);
    // A department curator holds no institution grant → no institution options.
    expect(facets.institutions).toEqual([]);
    // Person type is not unit-specific — it stays whole.
    expect(facets.roleCategories).toHaveLength(1);
  });

  it("narrows the institution facet to the viewer's own institution grants", async () => {
    mockGetEditSession.mockResolvedValue(CURATOR);
    mockUnitAdminFindMany.mockResolvedValue([{ entityType: "institution", entityId: "HSS" }]);
    mockLoadDataQualityFacets.mockResolvedValue({
      roleCategories: [],
      departments: [],
      centers: [],
      institutions: [
        { value: "inst:HSS", label: "Hospital for Special Surgery", count: 3 },
        { value: "inst:MSKCC", label: "Memorial Sloan Kettering Cancer Center", count: 5 },
      ],
    });
    const result = asEl(await EditScholarsPage({ searchParams: sp() }));
    const roster = asEl(result.props.children);
    const facets = roster.props.facets as { institutions: Array<{ value: string }> };
    expect(facets.institutions).toEqual([
      { value: "inst:HSS", label: "Hospital for Special Surgery", count: 3 },
    ]);
  });

  // Real bug this pins (found while writing this suite): the page filters
  // `departments` down to `{...d, divisions: d.divisions.filter(inScope)}.filter(d
  // => inScope(d) || d.divisions.length > 0)` — so a division-only curator's
  // PARENT department is never itself in `scope.unitCodes`, but it must still
  // survive the filter, carrying only their one in-scope division, or their
  // division would have nowhere to nest in the facet UI.
  it("a division-only curator's parent department survives the facet filter, carrying only their division", async () => {
    mockGetEditSession.mockResolvedValue(CURATOR);
    mockUnitAdminFindMany.mockResolvedValue([{ entityType: "division", entityId: "DIV1" }]);
    mockLoadDataQualityFacets.mockResolvedValue({
      roleCategories: [],
      departments: [
        {
          value: "dept:DEPT1",
          label: "Parent Dept",
          count: 5,
          divisions: [
            { value: "div:DIV1", label: "Mine (Parent Dept)", count: 2 },
            { value: "div:DIV2", label: "Not mine (Parent Dept)", count: 3 },
          ],
        },
        { value: "dept:DEPT9", label: "Unrelated Dept", count: 1, divisions: [] },
      ],
      centers: [],
      institutions: [],
    });

    const result = asEl(await EditScholarsPage({ searchParams: sp() }));
    const roster = asEl(result.props.children);
    const facets = roster.props.facets as {
      departments: Array<{ value: string; divisions: Array<{ value: string }> }>;
    };

    expect(facets.departments).toHaveLength(1);
    expect(facets.departments[0].value).toBe("dept:DEPT1");
    expect(facets.departments[0].divisions).toEqual([
      { value: "div:DIV1", label: "Mine (Parent Dept)", count: 2 },
    ]);
  });

  it("a curator never gets the superuser 'View as' affordance", async () => {
    mockGetEditSession.mockResolvedValue(CURATOR);
    mockUnitAdminFindMany.mockResolvedValue([{ entityType: "department", entityId: "DEPT1" }]);
    const result = asEl(await EditScholarsPage({ searchParams: sp() }));
    expect(asEl(result.props.children).props.canImpersonate).toBe(false);
  });

  it("superuser → renders the roster from a roster query", async () => {
    mockGetEditSession.mockResolvedValue(ADMIN);
    mockLoadDataQualityRoster.mockResolvedValue({
      entries: [ENTRY],
      total: 1,
      counts: { ...COUNTS, inScope: 1 },
    });
    const result = asEl(await EditScholarsPage({ searchParams: sp() }));
    expect(result.type).not.toBe(mockForbidden);
    const roster = asEl(result.props.children);
    expect(roster.type).toBe(mockRoster);
    expect(roster.props.total).toBe(1);
    expect(mockLoadDataQualityRoster).toHaveBeenCalledOnce();
  });

  // Every viewer who reaches the page sees Status — it's not gated at all.
  it("passes isVisible through to a row regardless of role", async () => {
    mockGetEditSession.mockResolvedValue(CURATOR);
    mockUnitAdminFindMany.mockResolvedValue([{ entityType: "department", entityId: "DEPT1" }]);
    mockLoadDataQualityRoster.mockResolvedValue({
      entries: [
        { ...ENTRY, cwid: "vis1", isVisible: true },
        { ...ENTRY, cwid: "hid1", isVisible: false },
      ],
      total: 2,
      counts: { ...COUNTS, inScope: 2 },
    });
    const result = asEl(await EditScholarsPage({ searchParams: sp() }));
    const roster = asEl(result.props.children);
    const entries = roster.props.entries as Array<{ cwid: string; isVisible: boolean }>;
    expect(entries.find((e) => e.cwid === "vis1")?.isVisible).toBe(true);
    expect(entries.find((e) => e.cwid === "hid1")?.isVisible).toBe(false);
  });

  it("no longer passes a canSeeCoi prop to ProfilesRoster at all — COI is gone from this page", async () => {
    mockGetEditSession.mockResolvedValue(ADMIN);
    const result = asEl(await EditScholarsPage({ searchParams: sp() }));
    const roster = asEl(result.props.children);
    expect(roster.props.canSeeCoi).toBeUndefined();
  });
});

describe("/edit/profiles — gap sanitization (COI never leaks into Profiles)", () => {
  // The key security-relevant assertion: not just no COI column rendered — the
  // query itself is narrowed server-side, so a crafted `?gap=has-coi` can't leak
  // COI presence through which rows come back, for ANY viewer of this page.
  it("forces gap to 'all' server-side despite ?gap=has-coi, for a superuser", async () => {
    mockGetEditSession.mockResolvedValue(ADMIN);
    await EditScholarsPage({ searchParams: sp({ gap: "has-coi" }) });
    const [opts] = mockLoadDataQualityRoster.mock.calls[0];
    expect(opts.gap).toBe("all");
  });

  it("forces gap to 'all' server-side despite ?gap=has-coi, for a non-superuser unit Owner/Curator", async () => {
    mockGetEditSession.mockResolvedValue(CURATOR);
    mockUnitAdminFindMany.mockResolvedValue([{ entityType: "department", entityId: "DEPT1" }]);
    await EditScholarsPage({ searchParams: sp({ gap: "has-coi" }) });
    const [opts] = mockLoadDataQualityRoster.mock.calls[0];
    expect(opts.gap).toBe("all");
  });

  it("passes a Profiles-native gap value (no-headshot) straight through", async () => {
    mockGetEditSession.mockResolvedValue(ADMIN);
    await EditScholarsPage({ searchParams: sp({ gap: "no-headshot" }) });
    const [opts] = mockLoadDataQualityRoster.mock.calls[0];
    expect(opts.gap).toBe("no-headshot");
  });

  it("passes the other Profiles-native gap value (no-overview) straight through too", async () => {
    mockGetEditSession.mockResolvedValue(ADMIN);
    await EditScholarsPage({ searchParams: sp({ gap: "no-overview" }) });
    const [opts] = mockLoadDataQualityRoster.mock.calls[0];
    expect(opts.gap).toBe("no-overview");
  });
});

describe("/edit/profiles — query parsing", () => {
  it("parses q, type, unit, gap, overviewAge, and page into the roster query", async () => {
    mockGetEditSession.mockResolvedValue(ADMIN);
    await EditScholarsPage({
      searchParams: sp({
        q: "  smith ",
        type: "postdoc",
        unit: "dept:MED",
        gap: "no-headshot",
        overviewAge: "lt1yr",
        page: "2",
      }),
    });
    const [opts] = mockLoadDataQualityRoster.mock.calls[0];
    expect(opts).toMatchObject({
      query: "smith",
      roleCategories: ["postdoc"],
      unitValues: ["dept:MED"],
      gap: "no-headshot",
      overviewAge: "lt1yr",
      limit: 100, // PAGE_SIZE
      offset: 200, // page 2 * PAGE_SIZE
    });
  });

  it("defaults a bad page to 0", async () => {
    mockGetEditSession.mockResolvedValue(ADMIN);
    await EditScholarsPage({ searchParams: sp({ page: "-3" }) });
    const [opts] = mockLoadDataQualityRoster.mock.calls[0];
    expect(opts.offset).toBe(0);
  });
});

// Render the real ProfilesRoster (the page tests above mock it). The per-row
// name is the link into the editor; there is no separate "Edit" link.
const ROW: import("@/lib/api/data-quality").DataQualityEntry = {
  cwid: "abc1001",
  slug: "abc",
  name: "Ada Lovelace",
  title: null,
  unit: null,
  roleCategory: null,
  isChair: false,
  isChief: false,
  leadership: null,
  leadershipTier: 3,
  isVisible: true,
  headshot: "present",
  headshotCheckedAt: null,
  hasOverview: true,
  overviewUpdatedAt: "2026-01-01T00:00:00.000Z",
  overviewState: "lt1yr",
  pendingCoiHigh: 0,
  pendingCoiMedium: 0,
  prominence: 1.2,
  editHref: "/edit/scholar/abc1001",
};

describe("ProfilesRoster — row name links to the editor", () => {
  // The module-level vi.mock replaces ProfilesRoster with a spy for the page
  // tests, so reach for the real implementation here.
  async function renderRoster(
    overrides: Partial<React.ComponentProps<typeof import("@/components/edit/profiles-roster").ProfilesRoster>> = {},
  ) {
    const { ProfilesRoster } = await vi.importActual<
      typeof import("@/components/edit/profiles-roster")
    >("@/components/edit/profiles-roster");
    render(
      <ProfilesRoster
        entries={[ROW]}
        total={1}
        counts={{ ...COUNTS, inScope: 1 }}
        facets={{ roleCategories: [], departments: [], centers: [], institutions: [] }}
        roleCategories={[]}
        units={[]}
        q=""
        gap="all"
        overviewAge="all"
        includeStudents={false}
        hiddenOnly={false}
        ranks={[]}
        page={0}
        pageSize={100}
        canImpersonate={false}
        viewerCwid="adm001"
        {...overrides}
      />,
    );
  }

  it("ORCID column: the iD in monospace with its confirmed state, or 'None on file'", async () => {
    await renderRoster({ entries: [{ ...ROW, orcid: "0000-0002-1825-0097", orcidConfirmed: false }] });
    const cell = screen.getByTestId(`roster-orcid-${ROW.cwid}`);
    expect(cell.querySelector(".font-mono")?.textContent).toBe("0000-0002-1825-0097");
    expect(cell.textContent).toContain("Not confirmed");
  });

  it("ORCID iD: an iD on file links to its evidence for a viewer who can open the On file tab", async () => {
    const entries = [{ ...ROW, orcid: "0000-0002-1825-0097", orcidConfirmed: true }];
    await renderRoster({ entries, orcidEvidence: true });
    const link = screen.getByTestId(`roster-orcid-evidence-${ROW.cwid}`);
    expect(link.textContent).toBe("Confirmed →");
    expect(link.getAttribute("href")).toBe(`/edit/orcid-queue?tab=onfile&open=${ROW.cwid}`);
    cleanup();
    await renderRoster({ entries });
    expect(screen.queryByTestId(`roster-orcid-evidence-${ROW.cwid}`)).toBeNull();
    expect(screen.getByTestId(`roster-orcid-${ROW.cwid}`).textContent).toContain("Confirmed");
  });

  it("no iD, viewer can open the look-up: a count To review shows, else 'Look up on ORCID'", async () => {
    await renderRoster({ orcidLookup: true, orcidToReview: { [ROW.cwid]: 2 } });
    const link = screen.getByTestId(`roster-orcid-lookup-${ROW.cwid}`);
    expect(link.textContent).toBe("2 to review →");
    expect(link.getAttribute("href")).toBe(`/edit/orcid-queue?lookup=${ROW.cwid}`);
    cleanup();
    await renderRoster({ orcidLookup: true });
    expect(screen.getByTestId(`roster-orcid-lookup-${ROW.cwid}`).textContent).toBe("Look up on ORCID →");
    cleanup();
    await renderRoster();
    expect(screen.queryByTestId(`roster-orcid-lookup-${ROW.cwid}`)).toBeNull();
  });

  it("Cornell college column: only when colleges are offered; the name (Dyson under SC Johnson), or the bare code, and paging keeps the filter", async () => {
    await renderRoster();
    expect(screen.queryByTestId(`roster-college-${ROW.cwid}`)).toBeNull();
    cleanup();
    const colleges = [{ value: "college:CVM", label: "College of Veterinary Medicine", count: 615 }];
    const facets = { roleCategories: [], departments: [], centers: [], institutions: [], colleges };
    await renderRoster({ facets, total: 250, units: ["college:CVM"], entries: [{ ...ROW, collegeCode: "CVM" }] });
    expect(screen.getByTestId(`roster-college-${ROW.cwid}`).textContent).toBe("College of Veterinary Medicine");
    expect(screen.getByTestId("roster-next").getAttribute("href")).toContain("unit=college%3ACVM");
    expect(screen.getByTestId("profiles-export-link").getAttribute("href")).toContain("unit=college%3ACVM");
    cleanup();
    await renderRoster({ facets, entries: [{ ...ROW, collegeCode: "AEM" }] });
    expect(screen.getByTestId(`roster-college-${ROW.cwid}`).textContent).toBe("Johnson College of Business");
    cleanup();
    await renderRoster({ facets, entries: [{ ...ROW, collegeCode: "LIBR" }] });
    expect(screen.getByTestId(`roster-college-${ROW.cwid}`).textContent).toBe("Other Cornell units");
  });

  it("no iD: 'None on file'; under an ORCID filter the name opens Identifiers & profiles and paging keeps the filter", async () => {
    await renderRoster({ total: 250, orcid: "missing", visibleOnly: true, includeStudents: true });
    expect(screen.getByTestId(`roster-orcid-${ROW.cwid}`).textContent).toBe("None on file");
    expect(screen.getByTestId(`roster-name-${ROW.cwid}`).getAttribute("href")).toBe(
      `${ROW.editHref}?attr=identifiers-profiles`,
    );
    const next = screen.getByTestId("roster-next").getAttribute("href") ?? "";
    expect(next).toContain("orcid=missing");
    expect(next).toContain("visibility=visible");
    expect(next).toContain("students=1");
    expect(screen.getByTestId("profiles-export-link").getAttribute("href")).toContain("orcid=missing");
  });

  it("renders the scholar name as a link to editHref (the name is the link text)", async () => {
    await renderRoster();
    const link = screen.getByTestId("roster-name-abc1001");
    expect(link.tagName.toLowerCase()).toBe("a");
    expect(link.getAttribute("href")).toBe("/edit/scholar/abc1001");
    // Accessibility: the link's accessible name is the scholar's name.
    expect(link.textContent).toBe("Ada Lovelace");
  });

  it("no longer renders a separate Edit link", async () => {
    await renderRoster();
    expect(screen.queryByTestId("roster-edit-abc1001")).toBeNull();
  });

  it("renders the View-as button when impersonation is allowed (not the viewer's own row)", async () => {
    await renderRoster({ canImpersonate: true, viewerCwid: "adm001" });
    expect(screen.getByTestId("view-as-abc1001")).toBeTruthy();
  });

  it("hides the View-as button on the viewer's own row", async () => {
    await renderRoster({ canImpersonate: true, viewerCwid: "abc1001" });
    expect(screen.queryByTestId("view-as-abc1001")).toBeNull();
  });

  it("hides the View-as button when impersonation is not allowed", async () => {
    await renderRoster({ canImpersonate: false });
    expect(screen.queryByTestId("view-as-abc1001")).toBeNull();
  });

  it("tags a hidden profile 'Hidden' (the only visibility cue — no Status column)", async () => {
    await renderRoster({
      entries: [
        {
          cwid: "abc1001",
          slug: "abc",
          name: "Ada Lovelace",
          title: null,
          unit: null,
          roleCategory: null,
          isChair: false,
          isChief: false,
          leadership: null,
          leadershipTier: 3,
          isVisible: false,
          headshot: "present",
          headshotCheckedAt: null,
          hasOverview: true,
          overviewUpdatedAt: "2026-01-01T00:00:00.000Z",
          overviewState: "lt1yr",
          pendingCoiHigh: 0,
          pendingCoiMedium: 0,
          prominence: 1.2,
          editHref: "/edit/scholar/abc1001",
        },
      ],
    });
    expect(screen.getByTestId("roster-hidden-abc1001").textContent).toBe("Hidden");
    expect(screen.getByRole("table").textContent).not.toContain("Status");
  });

  it("a visible profile gets no visibility tag", async () => {
    await renderRoster();
    expect(screen.queryByTestId("roster-hidden-abc1001")).toBeNull();
    expect(screen.getByRole("table").textContent).not.toContain("Visible");
  });

  it("shows the headshot as a lazy thumbnail when present, CWID in mono", async () => {
    await renderRoster();
    const imgs = screen.getByTestId("roster-row-abc1001").querySelectorAll("img");
    expect(imgs.length).toBeGreaterThan(0);
    for (const img of imgs) expect(img.getAttribute("loading")).toBe("lazy");
    expect(imgs[0].getAttribute("src")).toContain("abc1001");
    expect(screen.getByText("abc1001").className).toContain("font-mono");
  });

  it("the hover card fetches the card: email, titles (primary marked), overview excerpt, public link", async () => {
    const card = {
      cwid: "abc1001", name: "A Scholar", slug: "abc", isVisible: true, hasHeadshot: true,
      email: "abc1001@med.cornell.edu", personType: "Full-time faculty",
      titles: [
        { title: "Professor of Medicine", organization: "Medicine", isPrimary: true },
        { title: "Professor of Surgery", organization: "Surgery", isPrimary: false },
      ],
      hasOverview: true, overviewUpdatedAt: "2026-06-18T12:00:00.000Z", overviewExcerpt: "Studies things.",
    };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(card), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      await renderRoster();
      // Radix opens the card on trigger focus as well as hover (jsdom has no hover).
      fireEvent.focus(screen.getByTestId("roster-name-abc1001").closest("div")!.parentElement!);
      const el = await screen.findByTestId("scholar-card-email-abc1001", {}, { timeout: 2000 });
      expect(fetchMock).toHaveBeenCalledWith("/api/edit/scholar-card/abc1001");
      expect(el.getAttribute("href")).toBe("mailto:abc1001@med.cornell.edu");
      const body = screen.getByTestId("scholar-card-abc1001");
      expect(body.textContent).toContain("Full-time faculty");
      expect(body.textContent).toContain("Professor of MedicinePrimary");
      expect(body.textContent).toContain("Surgery");
      expect(body.textContent).toContain("Studies things.");
      expect(body.textContent).toContain("Edited Jun 18, 2026");
      expect(body.querySelector('a[href="/abc"]')?.textContent).toBe("Public profile");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("the name link still navigates on touch (Radix trigger cancels touchstart)", async () => {
    await renderRoster();
    const link = screen.getByTestId("roster-name-abc1001");
    const clicked = vi.fn((e: Event) => e.preventDefault());
    link.addEventListener("click", clicked);
    expect(fireEvent.touchEnd(link)).toBe(false);
    expect(clicked).toHaveBeenCalledTimes(1);
  });

  it("a missing headshot is a dashed initials circle, not an image", async () => {
    await renderRoster({ entries: [{ ...ROW, headshot: "missing" }] });
    const row = screen.getByTestId("roster-row-abc1001");
    expect(row.querySelector("img")).toBeNull();
    expect(screen.getByTestId("roster-avatar-missing-abc1001").textContent).toBe("AL");
  });

  it("the headshot tooltip says when the verdict was last checked (#2264)", async () => {
    await renderRoster({
      entries: [{ ...ROW, headshot: "missing", headshotCheckedAt: "2026-01-05T12:00:00.000Z" }],
    });
    expect(screen.getByTestId("roster-avatar-missing-abc1001").getAttribute("title")).toBe(
      "No headshot · checked Jan 5, 2026",
    );
  });

  it("a never-probed headshot says so in the tooltip", async () => {
    await renderRoster({ entries: [{ ...ROW, headshot: "unknown", headshotCheckedAt: null }] });
    expect(screen.getByTestId("roster-avatar-missing-abc1001").getAttribute("title")).toBe(
      "No headshot · not checked yet",
    );
  });

  it("formats counts with commas and links the gap chips to their filter", async () => {
    await renderRoster({
      total: 9438,
      counts: { ...COUNTS, inScope: 9438, missingHeadshot: 6720, missingOverview: 8886 },
    });
    expect(screen.getByTestId("profiles-result-count").textContent).toBe("Showing 1–100 of 9,438");
    expect(screen.getByTestId("profiles-gap-headshot").getAttribute("href")).toBe(
      "/edit/profiles?gap=no-headshot",
    );
    expect(screen.getByTestId("profiles-gap-overview").textContent).toContain("8,886");
  });

  it("never renders a COI column or cell — COI lives on /edit/coi now", async () => {
    await renderRoster();
    const table = screen.getByRole("table");
    expect(table.textContent).not.toContain("COI");
  });
});
