/**
 * `app/edit/orcid-coverage/page.tsx` — gate (`canViewDashboard`: a unit that has people)
 * and a render scoped to the page root, not `document.body`.
 */
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  mockGetEditSession: vi.fn(),
  mockGrant: vi.fn(),
  mockLoad: vi.fn(),
  mockScope: vi.fn(),
  mockFacets: vi.fn(),
  mockCount: vi.fn(),
  mockUnits: vi.fn(),
  mockReplace: vi.fn(),
  mockRedirect: vi.fn((url: string) => {
    throw new Error(`__REDIRECT__:${url}`);
  }),
}));

vi.mock("next/navigation", () => ({
  redirect: h.mockRedirect,
  notFound: vi.fn(),
  useRouter: () => ({ replace: h.mockReplace }),
}));
vi.mock("@/lib/auth/effective-identity", () => ({ getEffectiveEditSession: h.mockGetEditSession }));
vi.mock("@/lib/auth/functional-role-authz", () => ({ registryAdmitsDashboard: async () => false }));
vi.mock("@/lib/edit/dashboard-access", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/edit/dashboard-access")>()),
  loadOrcidCoverageScope: h.mockScope,
}));
vi.mock("@/lib/edit/orcid-coverage", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/edit/orcid-coverage")>()),
  loadOrcidCoverage: h.mockLoad,
}));
vi.mock("@/lib/edit/manageable-units", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/edit/manageable-units")>()),
  loadManageableUnits: h.mockUnits,
}));
vi.mock("@/lib/edit/orcid-queue.server", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/edit/orcid-queue.server")>()),
  countOrcidQueueWaiting: h.mockCount,
}));
vi.mock("@/components/edit/console-shell", () => ({
  ConsoleShell: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/edit/forbidden-edit-page", () => ({
  ForbiddenEditPage: () => <div data-testid="forbidden" />,
}));
vi.mock("@/lib/edit/honor-queue", () => ({
  isHonorsQueueTabVisible: () => false,
  countPendingHonors: vi.fn(),
}));
vi.mock("@/lib/edit/slug-request", () => ({
  isSlugRequestEnabled: () => false,
  countPendingSlugRequests: vi.fn(),
}));
vi.mock("@/lib/edit/authz", () => ({ logEditDenial: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: { read: { unitAdmin: { findFirst: h.mockGrant } }, write: {} } }));
vi.mock("@/lib/api/data-quality", () => ({ DATA_QUALITY_EXPORT_CAP: 5000, loadDataQualityFacets: h.mockFacets }));

import { campusSwitch, pickUnits } from "@/app/edit/orcid-coverage/filter-bar";
import EditOrcidCoveragePage from "@/app/edit/orcid-coverage/page";
import {
  buildOrcidCoverage,
  openAuthorshipImpact,
  parseOrcidCoverageParams,
  type OrcidLensInput,
  type ScholarRow,
} from "@/lib/edit/orcid-coverage";

const ADMIN = { cwid: "adm001", isSuperuser: true, isCommsSteward: false };
const sp = (o: Record<string, string> = {}) => Promise.resolve(o);
const TODAY = new Date("2026-09-18T00:00:00Z");
/** The mocked `db.read`, the loader's first argument. */
const DB = expect.anything();

const FACETS = {
  roleCategories: [
    { value: "full_time_faculty", label: "Full-time faculty", count: 3 },
    { value: "postdoc", label: "Postdoc", count: 1 },
  ],
  departments: [
    {
      value: "dept:AA1",
      label: "Dept A",
      count: 3,
      divisions: [{ value: "div:AA2", label: "Div X (Dept A)", count: 1 }],
    },
  ],
  centers: [{ value: "center:CC1", label: "Center Q", count: 2 }],
  institutions: [{ value: "inst:II1", label: "Inst Z", count: 4 }],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  h.mockCount.mockResolvedValue(7);
  h.mockUnits.mockResolvedValue({ departments: [], divisions: [], centers: [], cores: [], institutions: [], total: 0 });
  h.mockFacets.mockResolvedValue(FACETS);
  h.mockGetEditSession.mockResolvedValue(ADMIN);
  h.mockGrant.mockResolvedValue({ cwid: "cur001" });
  h.mockScope.mockResolvedValue({ all: true });
  h.mockLoad.mockImplementation(
    async (_db: unknown, params: ReturnType<typeof parseOrcidCoverageParams>) =>
      buildOrcidCoverage(
        [
          {
            cwid: "f1",
            roleCategory: "full_time_faculty",
            primaryDepartment: "Dept A",
            orcid: "0000-0002-1825-0097",
            orcidConfirmedAt: new Date("2026-09-20T00:00:00Z"),
          },
          {
            cwid: "f2",
            roleCategory: "full_time_faculty",
            primaryDepartment: "Dept A",
            orcid: null,
            orcidConfirmedAt: null,
          },
          {
            // An iD from Identity / RPM admin: asserted, NOT confirmed here.
            cwid: "f3",
            roleCategory: "full_time_faculty",
            primaryDepartment: "Dept A",
            orcid: "0000-0000-0000-001X",
            orcidConfirmedAt: null,
          },
          {
            cwid: "p1",
            roleCategory: "postdoc",
            primaryDepartment: "Dept B",
            orcid: null,
            orcidConfirmedAt: null,
          },
        ],
        [
          { cwid: "f1", pi: false },
          { cwid: "f2", pi: true },
          { cwid: "f3", pi: false },
        ],
        ["f2"],
        params,
        params.nih === "ever" ? new Set(["f1", "f2", "f3"]) : null,
        [
          {
            cwid: "p1",
            orcid: "iD-a",
            source: "rpm_inferred",
            articlesAccepted: 5,
            articlesRejected: 0,
          },
        ],
      ),
  );
});

describe("/edit/orcid-coverage", () => {
  it("signed-out → SAML redirect", async () => {
    h.mockGetEditSession.mockResolvedValue(null);
    await expect(EditOrcidCoveragePage({ searchParams: sp() })).rejects.toThrow(
      "__REDIRECT__:/api/auth/saml/login?return=/edit/orcid-coverage",
    );
    expect(h.mockLoad).not.toHaveBeenCalled();
  });

  it("no unit that has people → forbidden page, no data read", async () => {
    h.mockGetEditSession.mockResolvedValue({ cwid: "cur001", isSuperuser: false, isCommsSteward: false });
    h.mockGrant.mockResolvedValue(null);
    const { getByTestId } = render(await EditOrcidCoveragePage({ searchParams: sp() }));
    expect(getByTestId("forbidden")).toBeTruthy();
    expect(h.mockLoad).not.toHaveBeenCalled();
  });

  it("renders tiles, both tables and the filtered CSV link inside the page root", async () => {
    const { getByTestId } = render(
      await EditOrcidCoveragePage({ searchParams: sp({ nih: "ever" }) }),
    );
    const page = within(getByTestId("orcid-coverage-page"));
    expect(h.mockLoad).toHaveBeenCalledWith(DB, { types: [], units: [], nih: "ever" });
    const tiles = page.getByTestId("orcid-coverage-tiles").textContent;
    // nih=ever drops p1: f1 confirmed its iD, f3's is on file, f2 has none.
    expect(tiles).toContain("2 of 3 have an iD on file");
    expect(tiles).toContain("1 of 3 confirmed their iD here");
    expect(tiles).not.toContain("strong inference");
    const byRole = within(page.getByTestId("orcid-coverage-by-role"));
    expect(byRole.getByText("Full-time faculty")).toBeTruthy();
    expect(byRole.queryByText("Postdoc")).toBeNull(); // nih=ever drops p1
    // Summary columns by default; the full set is one click away and applies
    // to BOTH tables.
    const headerTexts = (testId: string) =>
      [...page.getByTestId(testId).querySelectorAll("thead th")].map((th) => th.textContent);
    expect(headerTexts("orcid-coverage-by-dept")).toEqual([
      "Department",
      "People",
      "Coverage",
      "Asserted",
      "NIH-funded",
      "NIH-funded, no ORCID ↓",
      "NIH PI, no eRA",
    ]);
    fireEvent.click(page.getByTestId("orcid-coverage-columns-all"));
    expect(headerTexts("orcid-coverage-by-role")).toHaveLength(15);
    const byDept = within(page.getByTestId("orcid-coverage-by-dept"));
    // Dept A under nih=ever: f1 (confirmed), f2 (none), f3 (Identity) → People 3,
    // Asserted 2, Confirmed 1, strong 0 — every column distinct, so a swapped cell shows.
    const deptA = byDept.getByText("Dept A").closest("tr")!;
    const cells = [...deptA.querySelectorAll("td")].map((td) => td.textContent);
    const headers = [
      ...page.getByTestId("orcid-coverage-by-dept").querySelectorAll("thead th"),
    ].map((th) => th.textContent);
    const cell = (h: string) => cells[headers.indexOf(h)];
    expect(cell("People")).toBe("3");
    expect(cell("Asserted")).toBe("2");
    expect(cell("Confirmed")).toBe("1");
    expect(cell("Inferred, strong")).toBe("0");
    expect(page.getByTestId("orcid-coverage-download").getAttribute("href")).toBe(
      "/edit/orcid-coverage/export?nih=ever",
    );
    expect(page.getByTestId("orcid-coverage-download-people").getAttribute("href")).toBe(
      "/edit/orcid-coverage/export/people?nih=ever",
    );
    const bar = page.getByTestId("orcid-coverage-filters");
    expect(within(bar).getByTestId("orcid-coverage-filter-nih").textContent).toBe(
      "Funding:Any NIH award, past or current",
    );
    // Never a per-person cell.
    expect(getByTestId("orcid-coverage-page").textContent).not.toMatch(/f1|0000-0002/);
    // The weak definition must match the fold: a second candidate demotes only when it is
    // itself strong-eligible (orcidTiers r6), so the copy must not say "several candidates".
    // The definitions sit behind "How we count", closed by default but in the DOM.
    const defs = page.getByTestId("orcid-coverage-definitions");
    expect(defs.hasAttribute("hidden")).toBe(true);
    fireEvent.click(page.getByTestId("orcid-coverage-how-we-count"));
    expect(defs.hasAttribute("hidden")).toBe(false);
    expect(defs.textContent).toContain(
      "No single strong candidate: a name-only registry match, thin support, a contradiction, or two or more strong candidate iDs.",
    );
    expect(getByTestId("orcid-coverage-page").textContent).not.toContain("several candidate");
  });

  it("names where inferences come from, with people per rule", async () => {
    const { getByTestId } = render(await EditOrcidCoveragePage({ searchParams: sp({ nih: "all" }) }));
    const sources = within(getByTestId("orcid-coverage-page")).getByTestId(
      "orcid-coverage-sources",
    );
    const cards = within(sources).getAllByTestId("orcid-coverage-source");
    expect(cards).toHaveLength(2);
    // The fixture's one candidate: p1, rpm_inferred with 5 accepted, 0 rejected → strong.
    const rpmRows = [...cards[0].querySelectorAll(".grid")].map((r) => r.textContent);
    expect(rpmRows[0]).toMatch(/^rpm_inferred.*Strong1people$/);
    expect(rpmRows[1]).toMatch(/^rpm_inferred.*Weak0people$/);
  });

  it("pins full-time faculty first, and the department table filters, sorts and folds", async () => {
    const depts = Array.from({ length: 17 }, (_, i) => ({
      key: `D${i}`,
      label: `Dept ${String(i).padStart(2, "0")}`,
      people: 20 - i,
      orcid: 0,
      confirmed: 0,
      strong: 0,
      weak: 0,
      era: 0,
      both: 0,
      nihPeople: i,
      nihOrcid: 0,
      nihStrong: 0,
      nihPi: 0,
      nihPiEra: 0,
    }));
    const role = (key: string, label: string, people: number) => ({
      ...depts[0],
      key,
      label,
      people,
    });
    h.mockLoad.mockResolvedValue({
      params: { types: [], units: [], nih: "all" },
      selected: depts[0],
      byRole: [
        role("affiliated", "Affiliated faculty", 50),
        role("full_time_faculty", "Full-time faculty", 9),
      ],
      // Loader order: outreach (NIH-funded without ORCID) desc.
      byDept: [...depts].reverse(),
      people: [],
      sources: { rpmStrong: 0, rpmWeak: 0, registryEmail: 0, registryWorks: 0, registryCrossref: 0, registryDoiSearch: 0, registryWeak: 0 },
    });
    const { getByTestId } = render(await EditOrcidCoveragePage({ searchParams: sp() }));
    const page = within(getByTestId("orcid-coverage-page"));
    const firstCells = (testId: string) =>
      [...page.getByTestId(testId).querySelectorAll("tbody tr")].map(
        (tr) => tr.querySelector("td")?.textContent,
      );
    expect(firstCells("orcid-coverage-by-role")).toEqual([
      "Full-time faculty",
      "Affiliated faculty",
    ]);
    // Top 15 of 17 in the loader's order, then the fold.
    expect(firstCells("orcid-coverage-by-dept")).toHaveLength(15);
    expect(firstCells("orcid-coverage-by-dept")[0]).toBe("Dept 16");
    const more = page.getByTestId("orcid-coverage-dept-more");
    expect(more.textContent).toBe("Show all 17");
    fireEvent.click(more);
    expect(firstCells("orcid-coverage-by-dept")).toHaveLength(17);
    // Click a header to re-sort: Department ascending.
    fireEvent.click(within(page.getByTestId("orcid-coverage-by-dept")).getByText("Department"));
    expect(firstCells("orcid-coverage-by-dept")[0]).toBe("Dept 00");
    // The text filter narrows and bypasses the fold.
    fireEvent.change(page.getByTestId("orcid-coverage-dept-filter"), {
      target: { value: "dept 1" },
    });
    expect(firstCells("orcid-coverage-by-dept")).toEqual([
      "Dept 10",
      "Dept 11",
      "Dept 12",
      "Dept 13",
      "Dept 14",
      "Dept 15",
      "Dept 16",
    ]);
    fireEvent.change(page.getByTestId("orcid-coverage-dept-filter"), { target: { value: "zzz" } });
    expect(firstCells("orcid-coverage-by-dept")).toEqual(["No departments match."]);
  });

  it("type + unit selection: chips, captions name the selection, CSV link carries it", async () => {
    const { getByTestId } = render(
      await EditOrcidCoveragePage({
        searchParams: Promise.resolve({ type: "postdoc", unit: ["dept:AA1", "center:CC1"] }),
      }),
    );
    expect(h.mockLoad).toHaveBeenCalledWith(
      DB,
      { types: ["postdoc"], units: ["dept:AA1", "center:CC1"], nih: "all" },
      { all: true },
      "unit",
      [
        { value: "dept:AA1", label: "Dept A" },
        { value: "center:CC1", label: "Center Q" },
      ],
    );
    const page = within(getByTestId("orcid-coverage-page"));
    const chips = page.getByTestId("orcid-coverage-chips");
    expect([...chips.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"))).toEqual([
      "Remove Person type: Postdoc",
      "Remove Department: Dept A",
      "Remove Center: Center Q",
    ]);
    expect(page.getByTestId("orcid-coverage-filter-dept").textContent).toBe("Department:Dept A");
    expect(page.getByTestId("orcid-coverage-by-role").querySelector("caption")?.textContent).toBe(
      "Every person type in Dept A or Center Q.",
    );
    expect(
      page.getByTestId("orcid-coverage-by-dept").querySelector("caption")?.textContent,
    ).toMatch(/^Postdoc in Dept A or Center Q, sorted by/);
    expect(page.getByTestId("orcid-coverage-download-people").getAttribute("href")).toBe(
      "/edit/orcid-coverage/export/people?type=postdoc&unit=dept%3AAA1&unit=center%3ACC1&nih=all",
    );
    // The tiles follow the person type too: the one postdoc.
    expect(page.getByTestId("orcid-coverage-unit-people").textContent).toContain(
      "People1Postdoc in Dept A or Center Q.",
    );
  });

  it("loader failure → unavailable notice, page root still renders", async () => {
    h.mockLoad.mockRejectedValue(new Error("boom"));
    const { getByTestId } = render(await EditOrcidCoveragePage({ searchParams: sp() }));
    const page = within(getByTestId("orcid-coverage-page"));
    expect(page.getByTestId("orcid-coverage-unavailable")).toBeTruthy();
    expect(page.queryByTestId("orcid-coverage-tiles")).toBeNull();
  });

  it("facet failure → numbers still render with the URL's filters; the panel becomes a notice", async () => {
    h.mockFacets.mockRejectedValue(new Error("facets down"));
    const { getByTestId } = render(
      await EditOrcidCoveragePage({
        searchParams: Promise.resolve({ type: "postdoc", unit: "dept:AA1", nih: "all" }),
      }),
    );
    const page = within(getByTestId("orcid-coverage-page"));
    // The selection is still applied: the loader got the URL's params.
    expect(h.mockLoad).toHaveBeenCalledWith(
      DB,
      { types: ["postdoc"], units: ["dept:AA1"], nih: "all" },
      { all: true },
      "department",
      [],
    );
    expect(page.queryByTestId("orcid-coverage-unavailable")).toBeNull();
    expect(page.getByTestId("orcid-coverage-tiles")).toBeTruthy();
    expect(page.getByTestId("orcid-coverage-by-role")).toBeTruthy();
    expect(page.getByTestId("orcid-coverage-by-dept")).toBeTruthy();
    expect(page.getByTestId("orcid-coverage-filters-unavailable").textContent).toBe(
      "Filters are unavailable right now.",
    );
    expect(page.queryByTestId("orcid-coverage-filters")).toBeNull();
    // No labels without facets: captions fall back to the raw values.
    expect(
      page.getByTestId("orcid-coverage-by-dept").querySelector("caption")?.textContent,
    ).toMatch(/^Postdoc in dept:AA1, sorted by/);
    expect(page.getByTestId("orcid-coverage-download").getAttribute("href")).toBe(
      "/edit/orcid-coverage/export?type=postdoc&unit=dept%3AAA1&nih=all",
    );
  });

  it("legacy dept= → one muted notice above the tables; absent otherwise", async () => {
    const legacy = render(
      await EditOrcidCoveragePage({ searchParams: sp({ dept: "Dept A", nih: "ever" }) }),
    );
    const page = within(legacy.getByTestId("orcid-coverage-page"));
    expect(h.mockLoad).toHaveBeenCalledWith(DB, { types: [], units: [], nih: "ever" });
    const note = page.getByTestId("orcid-coverage-legacy-dept");
    expect(note.textContent).toBe(
      "A department filter from an older link was ignored — pick it under Department.",
    );
    // Above the tables.
    expect(
      note.compareDocumentPosition(page.getByTestId("orcid-coverage-by-role")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    legacy.unmount();

    const plain = render(await EditOrcidCoveragePage({ searchParams: sp({ nih: "ever" }) }));
    expect(
      within(plain.getByTestId("orcid-coverage-page")).queryByTestId("orcid-coverage-legacy-dept"),
    ).toBeNull();
  });

  it("filter bar: removing a chip navigates with nih always set; Clear all resets to everyone", async () => {
    const { getByTestId } = render(
      await EditOrcidCoveragePage({
        searchParams: Promise.resolve({ type: "postdoc", unit: ["dept:AA1", "center:CC1"] }),
      }),
    );
    const page = within(getByTestId("orcid-coverage-page"));
    fireEvent.click(page.getByLabelText("Remove Person type: Postdoc"));
    // Empty type list + nih=all: "every type", not the bare-visit default.
    expect(h.mockReplace).toHaveBeenLastCalledWith(
      "/edit/orcid-coverage?unit=dept%3AAA1&unit=center%3ACC1&nih=all",
      { scroll: false },
    );
    fireEvent.click(page.getByTestId("orcid-coverage-clear-all"));
    expect(h.mockReplace).toHaveBeenLastCalledWith("/edit/orcid-coverage?nih=all", {
      scroll: false,
    });
    expect(page.queryByTestId("orcid-coverage-chips")).toBeNull();
  });

  it("the Publication Manager card carries the row-drop note", async () => {
    const { getByTestId } = render(await EditOrcidCoveragePage({ searchParams: sp() }));
    const [rpm, registry] = within(getByTestId("orcid-coverage-page")).getAllByTestId(
      "orcid-coverage-source",
    );
    expect(within(rpm).getByTestId("orcid-coverage-source-alert").textContent).toMatch(
      /^Sep 21Rows dropped from 12,553 to 7,303/,
    );
    expect(within(registry).queryByTestId("orcid-coverage-source-alert")).toBeNull();
  });
});

describe("/edit/orcid-coverage — people download", () => {
  it("over the cap: the sentence replaces the button, never a truncated file", async () => {
    const real = h.mockLoad.getMockImplementation()!;
    h.mockLoad.mockImplementation(async (...a: unknown[]) => ({
      ...(await real(...a)),
      people: Array.from({ length: 5001 }, (_, i) => ({ cwid: `p${i}` })),
    }));
    const { queryByTestId, getByTestId } = render(
      await EditOrcidCoveragePage({ searchParams: sp({ nih: "all" }) }),
    );
    expect(queryByTestId("orcid-coverage-download-people")).toBeNull();
    expect(getByTestId("orcid-coverage-people-cap").textContent).toBe(
      "Narrow the filters (limit 5000 people)",
    );
  });

  it("exactly at the cap: the button stays", async () => {
    const real = h.mockLoad.getMockImplementation()!;
    h.mockLoad.mockImplementation(async (...a: unknown[]) => ({
      ...(await real(...a)),
      people: Array.from({ length: 5000 }, (_, i) => ({ cwid: `p${i}` })),
    }));
    const { queryByTestId } = render(
      await EditOrcidCoveragePage({ searchParams: sp({ nih: "all" }) }),
    );
    expect(queryByTestId("orcid-coverage-download-people")).not.toBeNull();
    expect(queryByTestId("orcid-coverage-people-cap")).toBeNull();
  });
});

describe("/edit/orcid-coverage — campus", () => {
  const row = (cwid: string, roleCategory: string, primaryDepartment: string, campus: string, held = false) => ({
    cwid,
    roleCategory,
    primaryDepartment,
    campus,
    orcid: held ? `0000-0000-0000-${cwid}` : null,
    orcidConfirmedAt: held ? new Date("2026-09-20T00:00:00Z") : null,
  });
  const WCM = [
    row("f1", "full_time_faculty", "Dept A", "wcm", true),
    row("f2", "full_time_faculty", "Dept A", "wcm"),
    row("p1", "postdoc", "Dept B", "wcm"),
  ];
  const ITHACA = [
    row("g1", "ithaca_student_grad", "Physics", "ithaca"),
    row("g2", "ithaca_student_grad", "Physics", "ithaca"),
    row("i1", "ithaca_faculty", "Physics", "ithaca", true),
    row("r1", "ithaca_rte_faculty", "Dept A", "ithaca"),
  ];
  const headerTexts = (page: ReturnType<typeof within>, testId: string) =>
    [...page.getByTestId(testId).querySelectorAll("thead th")].map((th) => th.textContent);
  const bodyRows = (page: ReturnType<typeof within>, testId: string) =>
    [...page.getByTestId(testId).querySelectorAll("tbody tr")].map((tr) =>
      [...tr.children].map((c) => c.textContent),
    );

  beforeEach(() => {
    // The loader's population rule, on the fixture.
    h.mockLoad.mockImplementation(
      async (_db: unknown, params: ReturnType<typeof parseOrcidCoverageParams>) =>
        buildOrcidCoverage(
          params.campus === "all" ? [...WCM, ...ITHACA] : params.campus === "ithaca" ? ITHACA : WCM,
          [{ cwid: "f2", pi: true }],
          [],
          params,
          params.nih === "ever" ? new Set(["f2"]) : null,
        ),
    );
  });

  it("an unknown campus is the WCM page: same tiles, columns, facets and CSV link", async () => {
    const plain = render(await EditOrcidCoveragePage({ searchParams: sp({ nih: "all" }) }));
    const plainHtml = plain.getByTestId("orcid-coverage-page").innerHTML;
    plain.unmount();
    const { getByTestId } = render(
      await EditOrcidCoveragePage({ searchParams: sp({ nih: "all", campus: "mars" }) }),
    );
    expect(h.mockLoad).toHaveBeenLastCalledWith(DB, { types: [], units: [], nih: "all" });
    expect(getByTestId("orcid-coverage-page").innerHTML).toBe(plainHtml);
    const page = within(getByTestId("orcid-coverage-page"));
    expect(page.getByTestId("orcid-coverage-download").getAttribute("href")).toBe(
      "/edit/orcid-coverage/export?nih=all",
    );
    expect(page.queryByTestId("orcid-coverage-tiles-ithaca")).toBeNull();
    expect(headerTexts(page, "orcid-coverage-by-dept")).not.toContain("Campus");
  });

  it("Cornell Ithaca: the six-role order, no eRA / NIH columns or filters", async () => {
    const { getByTestId } = render(
      await EditOrcidCoveragePage({ searchParams: sp({ campus: "ithaca", nih: "ever" }) }),
    );
    // `nih` is a WCM concept: dropped, not applied.
    expect(h.mockLoad).toHaveBeenCalledWith(DB, { types: [], units: [], nih: "all", campus: "ithaca" });
    const page = within(getByTestId("orcid-coverage-page"));
    const tiles = page.getByTestId("orcid-coverage-tiles").textContent!;
    expect(tiles).not.toMatch(/NIH/);
    expect(tiles).toContain("People4Every person type.");
    expect(tiles).toContain("1 of 4 have an iD on file");
    // Profiles has no campus filter, so no count here can promise the same list.
    expect(page.getByTestId("orcid-coverage-tiles").querySelector("a")).toBeNull();
    expect(bodyRows(page, "orcid-coverage-by-role").map((r) => r[0])).toEqual([
      "Cornell Ithaca faculty",
      "Cornell Ithaca RTE faculty",
      "Cornell Ithaca grad student",
    ]);
    expect(headerTexts(page, "orcid-coverage-by-dept")).toEqual([
      "Department",
      "People ↓",
      "Coverage",
      "Asserted",
    ]);
    expect(bodyRows(page, "orcid-coverage-by-dept").map((r) => r[0])).toEqual(["Physics", "Dept A"]);
    const all = page.getByTestId("orcid-coverage-columns-all");
    expect(all.textContent).toBe("All 6");
    fireEvent.click(all);
    expect(headerTexts(page, "orcid-coverage-by-role")).toEqual([
      "Person type",
      "People",
      "Asserted",
      "Confirmed",
      "Asserted %",
      "Inferred, strong",
      "Inferred, weak",
    ]);
    expect(
      page.getByTestId("orcid-coverage-by-dept").querySelector("caption")?.textContent,
    ).toBe("All person types, sorted by people.");
    // Only the campus and person-type facets; the campus chip removes back to WCM.
    for (const k of ["nih", "dept", "center", "inst"]) {
      expect(page.queryByTestId(`orcid-coverage-filter-${k}`)).toBeNull();
    }
    expect(page.getByTestId("orcid-coverage-filter-campus").textContent).toBe(
      "Campus:Cornell Ithaca",
    );
    expect(page.getByTestId("orcid-coverage-download").getAttribute("href")).toBe(
      "/edit/orcid-coverage/export?nih=all&campus=ithaca",
    );
    fireEvent.click(page.getByLabelText("Remove Campus: Cornell Ithaca"));
    expect(h.mockReplace).toHaveBeenLastCalledWith("/edit/orcid-coverage?nih=all", {
      scroll: false,
    });
  });

  it("both: tile groups side by side, person types under a campus heading with a subtotal, a Campus column", async () => {
    const { getByTestId } = render(
      await EditOrcidCoveragePage({
        searchParams: Promise.resolve({ campus: "all", type: ["full_time_faculty", "ithaca_faculty"] }),
      }),
    );
    expect(h.mockLoad).toHaveBeenCalledWith(
      DB,
      { types: ["full_time_faculty", "ithaca_faculty"], units: [], nih: "all", campus: "all" },
    );
    const page = within(getByTestId("orcid-coverage-page"));
    const wcm = page.getByTestId("orcid-coverage-tiles-wcm").textContent!;
    const ithaca = page.getByTestId("orcid-coverage-tiles-ithaca").textContent!;
    // Each half under the person types picked: f1 + f2, and i1.
    expect(wcm).toMatch(/^Weill Cornell MedicinePeople2/);
    expect(wcm).toContain("1 of 2 have an iD on file");
    expect(ithaca).toMatch(/^Cornell IthacaPeople1/);
    expect(ithaca).toContain("1 of 1 have an iD on file");
    // Stacks on a phone: one column until `md`.
    expect(page.getByTestId("orcid-coverage-tiles").className).toContain("md:grid-cols-2");

    // Summary columns: name, People, Coverage, Asserted, NIH-funded, NIH-funded no ORCID, NIH PI no eRA.
    expect(
      bodyRows(page, "orcid-coverage-by-role").map((r) => [r[0], r[1], r[4]].filter((c) => c !== undefined)),
    ).toEqual([
      ["Weill Cornell Medicine"],
      ["Full-time faculty", "2", "1"],
      ["Postdoc", "1", "0"],
      ["Weill Cornell Medicine subtotal", "3", "1"],
      ["Cornell Ithaca"],
      ["Cornell Ithaca faculty", "1", "—"],
      ["Cornell Ithaca RTE faculty", "1", "—"],
      ["Cornell Ithaca grad student", "2", "—"],
      ["Cornell Ithaca subtotal", "4", "—"],
    ]);
    // One row group per campus, headed by a row-group header (not a column header).
    const groups = [...page.getByTestId("orcid-coverage-by-role").querySelectorAll("tbody")];
    expect(groups.map((g) => g.querySelector("tr:first-child > th")?.textContent)).toEqual([
      "Weill Cornell Medicine",
      "Cornell Ithaca",
    ]);
    for (const g of groups) {
      expect(g.querySelectorAll('th[scope="rowgroup"]')).toHaveLength(1);
      expect(g.querySelector("tr:last-child")?.textContent).toMatch(/ subtotal/);
    }
    expect(
      page.getByTestId("orcid-coverage-by-role").querySelector('th[scope="colgroup"]'),
    ).toBeNull();
    expect(page.getByTestId("orcid-coverage-by-dept").querySelectorAll("tbody")).toHaveLength(1);
    expect(headerTexts(page, "orcid-coverage-by-role")).not.toContain("Campus");
    expect(headerTexts(page, "orcid-coverage-by-dept").slice(0, 3)).toEqual([
      "Department",
      "Campus",
      "People ↓",
    ]);
    // `type` is literal on each campus: WCM full-time faculty + Ithaca faculty.
    expect(bodyRows(page, "orcid-coverage-by-dept").map((r) => r.slice(0, 3))).toEqual([
      ["Dept A", "Weill Cornell Medicine", "2"],
      ["Physics", "Cornell Ithaca", "1"],
    ]);
    fireEvent.click(within(page.getByTestId("orcid-coverage-by-dept")).getByText("Campus"));
    expect(bodyRows(page, "orcid-coverage-by-dept").map((r) => r[1])).toEqual([
      "Cornell Ithaca",
      "Weill Cornell Medicine",
    ]);
    expect(
      page.getByTestId("orcid-coverage-by-dept").querySelector("caption")?.textContent,
    ).toBe("Full-time faculty or Cornell Ithaca faculty, sorted by people.");
    expect(page.getByTestId("orcid-coverage-filter-campus").textContent).toBe("Campus:Both");
    expect(page.getByTestId("orcid-coverage-filter-nih")).toBeTruthy();
    expect(page.getByTestId("orcid-coverage-download").getAttribute("href")).toBe(
      "/edit/orcid-coverage/export?type=full_time_faculty&type=ithaca_faculty&nih=all&campus=all",
    );
    expect(getByTestId("orcid-coverage-page").textContent).not.toMatch(/\bf1\b|\bi1\b|0000-0000/);
  });

  it("Campus → Both from the bare landing page drops the default person type, so both campuses' departments list", async () => {
    const { getByTestId, baseElement } = render(
      await EditOrcidCoveragePage({ searchParams: sp() }),
    );
    // The bare visit: full-time faculty in the department table.
    expect(h.mockLoad).toHaveBeenLastCalledWith(
      DB,
      { types: ["full_time_faculty"], units: [], nih: "all" },
    );
    fireEvent.click(
      within(getByTestId("orcid-coverage-page")).getByTestId("orcid-coverage-filter-campus"),
    );
    fireEvent.click(within(baseElement).getByRole("radio", { name: "Both" }));
    expect(h.mockReplace).toHaveBeenLastCalledWith("/edit/orcid-coverage?nih=all&campus=all", {
      scroll: false,
    });
    // That URL is what a hand-typed ?campus=all parses to, and it lists Ithaca departments.
    const viaBar = parseOrcidCoverageParams(new URLSearchParams("nih=all&campus=all"));
    expect(viaBar).toEqual(parseOrcidCoverageParams({ campus: "all" }));
    const depts = buildOrcidCoverage([...WCM, ...ITHACA], [], [], viaBar, null).byDept;
    expect(new Set(depts.map((d) => d.campus))).toEqual(new Set(["wcm", "ithaca"]));
  });

  it("pickUnits: the first unit leaves Both and drops the bare visit's person type; a chosen type stays", () => {
    const bare = { nih: "ever" as const, units: [], types: ["full_time_faculty"] };
    expect(pickUnits({ ...bare, campus: "all" }, ["dept:AA1"])).toEqual({
      nih: "ever",
      units: ["dept:AA1"],
      types: [],
      campus: "wcm",
    });
    expect(pickUnits(bare, ["dept:AA1"]).types).toEqual([]);
    expect(pickUnits({ ...bare, types: ["postdoc"] }, ["dept:AA1"]).types).toEqual(["postdoc"]);
    // Full-time faculty picked with a unit on screen is a choice.
    expect(pickUnits({ ...bare, units: ["dept:AA1"] }, ["dept:AA1", "dept:BB1"]).types).toEqual([
      "full_time_faculty",
    ]);
  });

  it("campusSwitch: Both starts with no person type or unit; NIH stays (WCM half); one campus keeps its own types", () => {
    const sel = {
      nih: "ever" as const,
      units: ["dept:AA1"],
      types: ["full_time_faculty", "ithaca_postdoc"],
    };
    expect(campusSwitch(sel, "all")).toEqual({ ...sel, types: [], units: [], campus: "all" });
    expect(campusSwitch({ ...sel, campus: "ithaca" }, "all").types).toEqual([]);
    // Already on Both: a deliberate selection there is kept.
    const onBoth = { ...sel, campus: "all" as const };
    expect(campusSwitch(onBoth, "all")).toBe(onBoth);
    expect(campusSwitch(onBoth, "ithaca")).toEqual({
      nih: "all",
      units: [],
      types: ["ithaca_postdoc"],
      campus: "ithaca",
    });
    expect(campusSwitch(onBoth, "wcm")).toEqual({
      ...sel,
      types: ["full_time_faculty"],
      campus: "wcm",
    });
  });

  it("both + a WCM-only filter: the captions say it narrows WCM only", async () => {
    const { getByTestId } = render(
      await EditOrcidCoveragePage({ searchParams: sp({ campus: "all", nih: "ever" }) }),
    );
    const page = within(getByTestId("orcid-coverage-page"));
    expect(page.getByTestId("orcid-coverage-by-role").querySelector("caption")?.textContent).toBe(
      "Every person type · Any NIH award, past or current, by campus. The funding filter narrows Weill Cornell Medicine only.",
    );
    // f2 is the one NIH-funded WCM person; every Ithaca row stays.
    expect(
      bodyRows(page, "orcid-coverage-by-role")
        .filter((r) => /subtotal/.test(r[0] ?? ""))
        .map((r) => [r[0], r[1]]),
    ).toEqual([
      ["Weill Cornell Medicine subtotal", "1"],
      ["Cornell Ithaca subtotal", "4"],
    ]);
  });
});

/** Open authorship rows waiting on an ORCID confirmation: one tile in the library's
 *  panel and a definition; both absent when the fold has no fresh counts. */
describe("/edit/orcid-coverage — open authorship rows waiting", () => {
  const A = "0000-0002-1825-0097";
  const B = "0000-0001-0000-000X";
  const C = "0000-0001-0000-0003";
  const person = (
    cwid: string,
    roleCategory: string,
    primaryDepartment: string,
    orcid: string | null = null,
    confirmed = false,
    campus?: string,
  ): ScholarRow => ({
    cwid,
    roleCategory,
    primaryDepartment,
    orcid,
    orcidConfirmedAt: confirmed ? new Date("2026-09-20T00:00:00Z") : null,
    ...(campus ? { campus } : {}),
  });
  const WCM = [
    person("f1", "full_time_faculty", "Dept A", A, true), // confirmed: 0
    person("f2", "full_time_faculty", "Dept A", C), // unconfirmed: 12
    person("p1", "postdoc", "Dept B"), // candidate B: 1,300
  ];
  const ITHACA = [person("n1", "ithaca_faculty", "Physics", null, false, "ithaca")]; // candidate B too
  const cand = (cwid: string) => ({
    cwid,
    orcid: B,
    source: "orcid_email",
    articlesAccepted: 0,
    articlesRejected: 0,
  });
  const REFRESHED = new Date("2026-11-17T15:00:00Z");
  const NOW = new Date("2026-11-18T12:00:00Z");
  const withRows = (refreshedAt: Date | null) => {
    const impact =
      refreshedAt === null
        ? null
        : openAuthorshipImpact(
            [
              // f1 confirmed A: its rows wait on nobody.
              { orcid: A, openRows: 40, refreshedAt },
              { orcid: C, openRows: 12, refreshedAt },
              { orcid: B, openRows: 1300, refreshedAt },
            ],
            NOW,
          );
    h.mockLoad.mockImplementation(
      async (_db: unknown, params: ReturnType<typeof parseOrcidCoverageParams>) =>
        buildOrcidCoverage(
          params.campus === "all" ? [...WCM, ...ITHACA] : params.campus === "ithaca" ? ITHACA : WCM,
          [],
          [],
          params,
          null,
          [cand("p1"), cand("n1")],
          [],
          null,
          impact,
        ),
    );
  };
  const headers = (page: ReturnType<typeof within>, testId: string) =>
    [...page.getByTestId(testId).querySelectorAll("thead th")].map((th) => th.textContent);
  it("with fresh counts: a tile in the library's closed panel at the bottom, and the definition", async () => {
    withRows(REFRESHED);
    const { getByTestId } = render(
      await EditOrcidCoveragePage({ searchParams: sp({ nih: "all" }) }),
    );
    const page = within(getByTestId("orcid-coverage-page"));
    const tile = page.getByTestId("orcid-coverage-waiting").textContent;
    expect(tile).toContain("Open authorship rows waiting on an ORCID confirmation");
    expect(tile).toContain("1,312rows across 2 people");
    expect(tile).toContain("Every person type.");
    expect(tile).toContain("as of Nov 17, 2026");
    const panel = page.getByTestId("orcid-coverage-matching");
    expect(panel.contains(page.getByTestId("orcid-coverage-waiting"))).toBe(true);
    expect(panel.contains(page.getByTestId("orcid-coverage-sources"))).toBe(true);
    expect(panel.hasAttribute("open")).toBe(false);
    expect(
      page.getByTestId("orcid-coverage-by-dept").compareDocumentPosition(panel) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    for (const t of ["orcid-coverage-by-role", "orcid-coverage-by-dept"])
      expect(headers(page, t)).not.toContain("Open rows waiting");
    expect(getByTestId("orcid-coverage-page").textContent).toContain(
      "A person whose iD is already confirmed counts zero.",
    );
    expect(getByTestId("orcid-coverage-page").textContent).toContain(
      "Each row is counted once, even when two people hold its iD.",
    );
  });

  it("not for anyone else: no panel and no definition, whatever the counts", async () => {
    withRows(REFRESHED);
    for (const viewer of [
      { cwid: "obs001", isSuperuser: false, isCommsSteward: true, isObserver: true },
      { cwid: "cur001", isSuperuser: false, isCommsSteward: false },
    ]) {
      h.mockGetEditSession.mockResolvedValue(viewer);
      const { getByTestId, unmount } = render(
        await EditOrcidCoveragePage({ searchParams: sp({ unit: "dept:AA1", nih: "all" }) }),
      );
      const page = within(getByTestId("orcid-coverage-page"));
      expect(page.queryByTestId("orcid-coverage-matching")).toBeNull();
      expect(page.queryByTestId("orcid-coverage-sources")).toBeNull();
      expect(getByTestId("orcid-coverage-page").textContent).not.toMatch(/Open authorship rows|orcid_candidate/);
      unmount();
    }
  });

  it("empty or stale table: no tile, no definition; the page is what it is without the feature", async () => {
    withRows(null);
    const none = render(await EditOrcidCoveragePage({ searchParams: sp({ nih: "all" }) }));
    const html = none.getByTestId("orcid-coverage-page").innerHTML;
    const page = within(none.getByTestId("orcid-coverage-page"));
    expect(page.queryByTestId("orcid-coverage-waiting")).toBeNull();
    expect(html).not.toContain("Open authorship rows");
    expect(page.getByTestId("orcid-coverage-columns-all").textContent).toBe("All 14");
    none.unmount();

    // 49 hours old at NOW: `openAuthorshipImpact` gives the fold nothing.
    withRows(new Date("2026-11-16T11:00:00Z"));
    const stale = render(await EditOrcidCoveragePage({ searchParams: sp({ nih: "all" }) }));
    expect(stale.getByTestId("orcid-coverage-page").innerHTML).toBe(html);
  });

  it("follows the campus: Cornell Ithaca alone; over both, a shared iD's rows count once", async () => {
    withRows(REFRESHED);
    const tile = async (q: Record<string, string>) => {
      const { getByTestId, unmount } = render(await EditOrcidCoveragePage({ searchParams: sp(q) }));
      const text = getByTestId("orcid-coverage-waiting").textContent;
      unmount();
      return text;
    };
    expect(await tile({ campus: "ithaca" })).toContain("1,300rows across 1 person");
    // p1 and n1 both hold B.
    expect(await tile({ campus: "all", nih: "all" })).toContain("1,312rows across 3 people");
  });

  it("the tile's scope names the unit and NIH filters it follows", async () => {
    withRows(REFRESHED);
    const { getByTestId } = render(
      await EditOrcidCoveragePage({ searchParams: sp({ unit: "dept:AA1", nih: "none" }) }),
    );
    expect(
      within(getByTestId("orcid-coverage-page")).getByTestId("orcid-coverage-waiting").textContent,
    ).toContain("Every person type in Dept A · No NIH award on file.");
  });
});

describe("/edit/orcid-coverage — unit mode", () => {
  const CURATOR = { cwid: "cur001", isSuperuser: false, isCommsSteward: false };
  // Department AA1 (so its division AA2 too) and center CC1; not institution II1.
  const SCOPE = { all: false, unitCodes: ["AA1", "AA2"], centerCodes: ["CC1"], institutionCodes: [] };
  beforeEach(() => {
    h.mockGetEditSession.mockResolvedValue(CURATOR);
    h.mockScope.mockResolvedValue(SCOPE);
  });

  it("the loader gets the scope; another unit in the URL is dropped; a bare visit is every person type", async () => {
    // A department beside a center: one row per unit.
    const BOTH_UNITS = [
      { value: "dept:AA1", label: "Dept A" },
      { value: "center:CC1", label: "Center Q" },
    ];
    render(await EditOrcidCoveragePage({ searchParams: sp({ unit: "inst:II1", campus: "all" }) }));
    expect(h.mockLoad).toHaveBeenLastCalledWith(DB, { types: [], units: [], nih: "all" }, SCOPE, "unit", BOTH_UNITS);
    render(await EditOrcidCoveragePage({ searchParams: sp() }));
    expect(h.mockLoad).toHaveBeenLastCalledWith(DB, { types: [], units: [], nih: "all" }, SCOPE, "unit", BOTH_UNITS);
    render(await EditOrcidCoveragePage({ searchParams: sp({ unit: "div:AA2", nih: "all" }) }));
    expect(h.mockLoad).toHaveBeenLastCalledWith(
      DB,
      { types: [], units: ["div:AA2"], nih: "all" },
      SCOPE,
      "unit",
      [{ value: "div:AA2", label: "Div X (Dept A)" }],
    );
  });

  it("three plain tiles about their people, each count linked to its list in Profiles; no site-wide tile", async () => {
    const { getByTestId } = render(
      await EditOrcidCoveragePage({ searchParams: sp({ unit: "dept:AA1", nih: "all" }) }),
    );
    const page = within(getByTestId("orcid-coverage-page"));
    const tiles = page.getByTestId("orcid-coverage-tiles").textContent ?? "";
    expect(tiles).not.toMatch(/Full-time faculty|All active people|NIH-funded/);
    expect(page.getByTestId("orcid-coverage-unit-people").textContent).toContain("People4");
    expect(page.getByTestId("orcid-coverage-unit-people").textContent).toContain(
      "Every person type in Dept A.",
    );
    expect(page.getByTestId("orcid-coverage-unit-orcid").textContent).toContain("2 of 4 have an iD on file");
    expect(page.getByTestId("orcid-coverage-unit-confirmed").textContent).toContain("1 of 4 confirmed");
    // No pipeline internals for a unit administrator.
    expect(page.queryByTestId("orcid-coverage-matching")).toBeNull();
    const list = "unit=dept%3AAA1";
    const tail = "students=1&visibility=visible";
    const missing = page.getByTestId("orcid-coverage-unit-missing");
    expect(missing.textContent).toBe("2 without an iD");
    expect(missing.getAttribute("href")).toBe(`/edit/profiles?${list}&orcid=missing&${tail}`);
    const unconfirmed = page.getByTestId("orcid-coverage-unit-unconfirmed");
    expect(unconfirmed.textContent).toBe("1 on file, not yet confirmed");
    expect(unconfirmed.getAttribute("href")).toBe(`/edit/profiles?${list}&orcid=unconfirmed&${tail}`);
    expect(page.getByTestId("orcid-coverage-unit-people-link").getAttribute("href")).toBe(
      `/edit/profiles?${list}&${tail}`,
    );
  });

  it("no unit selected: all their units, named; the links fall back to the roster's own scope", async () => {
    const { getByTestId } = render(await EditOrcidCoveragePage({ searchParams: sp() }));
    const page = within(getByTestId("orcid-coverage-page"));
    expect(page.getByTestId("orcid-coverage-unit-people").textContent).toContain(
      "Every person type in your units: Dept A, Center Q.",
    );
    expect(page.getByTestId("orcid-coverage-unit-missing").getAttribute("href")).toBe(
      "/edit/profiles?orcid=missing&students=1&visibility=visible",
    );
  });

  it("under a funding filter the counts still open their list, filtered the same way", async () => {
    const { getByTestId } = render(
      await EditOrcidCoveragePage({ searchParams: sp({ nih: "ever" }) }),
    );
    const missing = within(getByTestId("orcid-coverage-page")).getByTestId("orcid-coverage-unit-missing");
    expect(missing.getAttribute("href")).toBe(
      "/edit/profiles?nih=ever&orcid=missing&students=1&visibility=visible",
    );
    expect(missing.textContent).toBe("1 without an iD");
  });

  it("a unit that is not theirs: one line says so; none when every unit asked for is theirs", async () => {
    const other = render(
      await EditOrcidCoveragePage({ searchParams: sp({ unit: "inst:II1", nih: "all" }) }),
    );
    expect(other.getByTestId("orcid-coverage-dropped-unit").textContent).toBe(
      "That unit is not one you administer, so this shows your own units.",
    );
    other.unmount();
    const own = render(
      await EditOrcidCoveragePage({ searchParams: sp({ unit: "dept:AA1", nih: "all" }) }),
    );
    expect(own.queryByTestId("orcid-coverage-dropped-unit")).toBeNull();
  });

  it("person types carry no headcount for a scoped viewer (the counts are site-wide)", async () => {
    const { getByTestId } = render(await EditOrcidCoveragePage({ searchParams: sp() }));
    fireEvent.click(within(getByTestId("orcid-coverage-filters")).getByTestId("orcid-coverage-filter-type"));
    const options = [...document.body.querySelectorAll('[role="checkbox"]')].map((o) => o.textContent);
    expect(options).toEqual(["Full-time faculty", "Postdoc"]);
  });

  it("Cornell Ithaca rows in the tables: no eRA / NIH columns when they are everyone, a Campus column when mixed", async () => {
    const counts = { people: 2, orcid: 1, confirmed: 0, strong: 0, weak: 0, era: 0, both: 0 };
    const nih = { nihPeople: 0, nihOrcid: 0, nihStrong: 0, nihPi: 0, nihPiEra: 0 };
    const row = (campus: "wcm" | "ithaca", key: string) => ({ key, label: key, campus, ...counts, ...nih });
    const data = (rows: ReturnType<typeof row>[]) => ({
      params: { types: [], units: [], nih: "all" },
      selected: { ...counts, ...nih },
      sources: { rpmStrong: 0, rpmWeak: 0, registryEmail: 0, registryWorks: 0, registryCrossref: 0, registryDoiSearch: 0, registryWeak: 0 },
      byRole: rows,
      byDept: rows,
      people: [],
    });
    const headers = (root: HTMLElement) =>
      [...within(root).getByTestId("orcid-coverage-by-dept").querySelectorAll("thead th")].map(
        (th) => th.textContent,
      );
    h.mockLoad.mockResolvedValue(data([row("ithaca", "Physics")]));
    const cornell = render(await EditOrcidCoveragePage({ searchParams: sp() }));
    expect(headers(cornell.container).join("|")).not.toMatch(/NIH|eRA|Campus/);
    cornell.unmount();
    h.mockLoad.mockResolvedValue(data([row("ithaca", "Physics"), row("wcm", "Physics")]));
    const mixed = render(await EditOrcidCoveragePage({ searchParams: sp() }));
    expect(headers(mixed.container)).toContain("Campus");
    const body = within(mixed.container).getByTestId("orcid-coverage-by-dept").querySelectorAll("tbody tr");
    expect(body).toHaveLength(2);
    expect([...body].map((tr) => tr.textContent).join("|")).toMatch(/Cornell Ithaca.*—/);
  });

  it("the filter bar offers only their units and no campus choice", async () => {
    const { getByTestId } = render(await EditOrcidCoveragePage({ searchParams: sp() }));
    const bar = within(getByTestId("orcid-coverage-filters"));
    expect(bar.queryByTestId("orcid-coverage-filter-campus")).toBeNull();
    expect(bar.getByTestId("orcid-coverage-filter-nih")).toBeTruthy();
    fireEvent.click(bar.getByTestId("orcid-coverage-filter-dept"));
    expect(document.body.textContent).toContain("Div X (Dept A)");
    fireEvent.click(bar.getByTestId("orcid-coverage-filter-inst"));
    expect(document.body.textContent).not.toContain("Inst Z");
  });

  it("an educational program is not shown as a department: a class-year table, no person-type filter", async () => {
    h.mockFacets.mockResolvedValue({
      ...FACETS,
      departments: [
        {
          value: "dept:GS1",
          label: "Graduate School",
          count: 5,
          divisions: [{ value: "div:GS2", label: "Program P (Graduate School)", count: 5 }],
        },
        ...FACETS.departments,
      ],
    });
    // A curator of one program (a division of the Graduate School).
    h.mockScope.mockResolvedValue({ all: false, unitCodes: ["GS2"], centerCodes: [], institutionCodes: [] });
    const program = render(await EditOrcidCoveragePage({ searchParams: sp() }));
    const page = within(program.getByTestId("orcid-coverage-page"));
    expect(page.getByTestId("orcid-coverage-by-dept-section").querySelector("h2")?.textContent).toBe(
      "By graduation year",
    );
    // Nothing "by department" is left: no department CSV link, and no person-type filter.
    expect(page.queryByTestId("orcid-coverage-download")).toBeNull();
    expect(page.queryByTestId("orcid-coverage-filter-type")).toBeNull();
    expect(page.getByTestId("orcid-coverage-by-role")).toBeTruthy();
    expect(page.getByTestId("orcid-coverage-unit-people").textContent).toContain(
      "Every person type in your units: Program P (Graduate School).",
    );
    expect(page.getByTestId("orcid-coverage-tiles").textContent).not.toMatch(/faculty|department/i);
    program.unmount();
    // A department admin keeps the department table.
    h.mockScope.mockResolvedValue(SCOPE);
    const dept = render(await EditOrcidCoveragePage({ searchParams: sp() }));
    expect(dept.getByTestId("orcid-coverage-by-dept-section")).toBeTruthy();
    expect(dept.getByTestId("orcid-coverage-filter-type")).toBeTruthy();
  });
});

describe("/edit/orcid-coverage — links to the ORCID queue", () => {
  const CURATOR = { cwid: "cur001", isSuperuser: false, isCommsSteward: false };
  const SCOPE = { all: false, unitCodes: ["AA1", "AA2"], centerCodes: ["CC1"], institutionCodes: [] };
  const DEPT_ADMIN = {
    departments: [{ kind: "department", code: "AA1", name: "Dept A", role: "curator" }],
    divisions: [],
    centers: [],
    cores: [],
    institutions: [],
    total: 1,
  };
  const unitPage = async (q: Record<string, string> = { unit: "dept:AA1", nih: "all" }) => {
    h.mockGetEditSession.mockResolvedValue(CURATOR);
    h.mockScope.mockResolvedValue(SCOPE);
    h.mockUnits.mockResolvedValue(DEPT_ADMIN);
    return within(render(await EditOrcidCoveragePage({ searchParams: sp(q) })).getByTestId("orcid-coverage-page"));
  };

  beforeEach(() => {
    vi.stubEnv("ORCID_LIBRARIAN_QUEUE", "on");
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("unit mode: a fourth tile counts people with a suggestion, linked to the queue with the same filters", async () => {
    const page = await unitPage();
    expect(page.getByTestId("orcid-coverage-unit-queue").textContent).toContain("Suggested iDs waiting7");
    const link = page.getByTestId("orcid-coverage-unit-queue-link");
    expect(link.textContent).toBe("7 people have a suggestion to review");
    // Unit mode leaves the campus open: coverage counts every campus in their units.
    expect(link.getAttribute("href")).toBe("/edit/orcid-queue?unit=dept%3AAA1");
    // The count runs the queue's own predicate, scoped to the viewer, under the same filter.
    expect(h.mockCount).toHaveBeenCalledWith(
      DB,
      { types: [], units: ["dept:AA1"], sources: [], campuses: [] },
      { all: false, actor: "cur001" },
    );
  });

  it("the tile follows the person type and the funding filter, like its neighbours", async () => {
    let page = await unitPage({ unit: "dept:AA1", type: "postdoc", nih: "all" });
    expect(page.getByTestId("orcid-coverage-unit-queue-link").getAttribute("href")).toBe(
      "/edit/orcid-queue?type=postdoc&unit=dept%3AAA1",
    );
    expect(h.mockCount.mock.calls[0]![1].types).toEqual(["postdoc"]);
    cleanup();
    h.mockCount.mockClear();
    page = await unitPage({ unit: "dept:AA1", nih: "ever" });
    expect(page.getByTestId("orcid-coverage-unit-queue-link").getAttribute("href")).toBe(
      "/edit/orcid-queue?unit=dept%3AAA1&nih=ever",
    );
    expect(h.mockCount.mock.calls[0]![1].funding).toBe("ever");
  });

  it("a unit outside the viewer's scope is dropped before the link and the count", async () => {
    const page = await unitPage({ unit: "inst:II1", nih: "all" });
    expect(page.getByTestId("orcid-coverage-unit-queue-link").getAttribute("href")).toBe("/edit/orcid-queue");
    expect(h.mockCount.mock.calls[0]![1].units).toEqual([]);
  });

  it("no tile and no link when the queue flag is off, or the viewer cannot open the queue", async () => {
    vi.stubEnv("ORCID_LIBRARIAN_QUEUE", "off");
    let page = await unitPage();
    expect(page.queryByTestId("orcid-coverage-unit-queue")).toBeNull();
    expect(page.queryByTestId("orcid-coverage-queue-link")).toBeNull();
    expect(h.mockCount).not.toHaveBeenCalled();
    vi.stubEnv("ORCID_LIBRARIAN_QUEUE", "on");
    h.mockUnits.mockResolvedValue({ ...DEPT_ADMIN, departments: [], total: 0 });
    h.mockGetEditSession.mockResolvedValue(CURATOR);
    cleanup();
    page = within(
      render(await EditOrcidCoveragePage({ searchParams: sp({ nih: "all" }) })).getByTestId("orcid-coverage-page"),
    );
    expect(page.queryByTestId("orcid-coverage-unit-queue")).toBeNull();
    expect(page.queryByTestId("orcid-coverage-queue-link")).toBeNull();
    expect(h.mockCount).not.toHaveBeenCalled();
  });

  it("a count failure logs and drops only the tile; the numbers and the plain link stay", async () => {
    h.mockCount.mockRejectedValue(new Error("replica down"));
    const page = await unitPage();
    expect(page.queryByTestId("orcid-coverage-unit-queue")).toBeNull();
    expect(page.getByTestId("orcid-coverage-unit-people").textContent).toContain("People4");
    expect(page.getByTestId("orcid-coverage-queue-link")).toBeTruthy();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("orcid_coverage_queue_count_failed"));
  });

  it("a superuser gets the same tile and links for the same unit; with no unit, WCM's", async () => {
    const admin = await unitPage();
    const href = (p: typeof admin, id: string) => p.getByTestId(id).getAttribute("href");
    const ids = ["orcid-coverage-queue-link", "orcid-coverage-unit-queue-link", "orcid-coverage-unit-missing"];
    const theirs = ids.map((id) => href(admin, id));
    cleanup();
    h.mockGetEditSession.mockResolvedValue(ADMIN);
    h.mockScope.mockResolvedValue({ all: true });
    h.mockUnits.mockClear();
    const site = async (q: Record<string, string>) =>
      within(render(await EditOrcidCoveragePage({ searchParams: sp(q) })).getByTestId("orcid-coverage-page"));
    const picked = await site({ unit: "dept:AA1", nih: "all" });
    expect(ids.map((id) => href(picked, id))).toEqual(theirs);
    expect(h.mockUnits).not.toHaveBeenCalled();
    cleanup();
    const none = await site({ type: "postdoc", nih: "all" });
    expect(href(none, "orcid-coverage-unit-queue-link")).toBe("/edit/orcid-queue?type=postdoc&campus=wcm");
    cleanup();
    // The college view leaves grad students out, so the tile's queue does too.
    const cornell = href(await site({ unit: "inst:Cornell", nih: "all" }), "orcid-coverage-unit-queue-link");
    expect(cornell).toContain("type=ithaca_faculty");
    expect(cornell).not.toContain("ithaca_student_grad");
    cleanup();
    // One count cannot be split over two campuses.
    expect((await site({ campus: "all" })).queryByTestId("orcid-coverage-unit-queue")).toBeNull();
  });
});

describe("/edit/orcid-coverage — unit lens", () => {
  const CURATOR = { cwid: "cur001", isSuperuser: false, isCommsSteward: false };
  const at = new Date("2026-09-20T00:00:00Z");
  const row = (cwid: string, roleCategory: string, over: Partial<ScholarRow> = {}): ScholarRow => ({
    cwid,
    roleCategory,
    primaryDepartment: "Dept A",
    orcid: null,
    orcidConfirmedAt: null,
    orcidConfirmMethod: null,
    ...over,
  });
  /** The loader as a fold over `rows`, with the lens input the real loader would build. */
  const lensLoad = (rows: ScholarRow[], lens: OrcidLensInput, nih: string[] = []) =>
    h.mockLoad.mockImplementation(async (_db: unknown, params: ReturnType<typeof parseOrcidCoverageParams>) =>
      buildOrcidCoverage(
        rows,
        nih.map((cwid) => ({ cwid, pi: false })),
        [],
        params,
        null,
        [],
        [],
        null,
        null,
        lens,
      ),
    );
  const headers = (root: ReturnType<typeof within>, testId: string) =>
    [...root.getByTestId(testId).querySelectorAll("thead th")].map((th) => th.textContent);
  const body = (root: ReturnType<typeof within>, testId: string) =>
    [...root.getByTestId(testId).querySelectorAll("tbody tr")].map((tr) =>
      [...tr.querySelectorAll("td")].map((td) => td.textContent),
    );
  const unitPage = async (scope: object, q: Record<string, string> = {}) => {
    h.mockGetEditSession.mockResolvedValue(CURATOR);
    h.mockScope.mockResolvedValue(scope);
    const el = render(await EditOrcidCoveragePage({ searchParams: sp(q) })).getByTestId("orcid-coverage-page");
    return Object.assign(within(el), { el });
  };

  it("one department: by division, Without an iD and Suggested iD waiting, (n waiting), a linked total row", async () => {
    // e1's iD was confirmed by email: its open suggestion is outside the queue's To review.
    const rows = [
      row("abc0001", "full_time_faculty", { orcid: "0000-0000-0000-0001", orcidConfirmedAt: at }),
      row("abc0002", "full_time_faculty"),
      row("abc0003", "full_time_faculty"),
      row("abc0004", "postdoc"),
      row("abc0005", "full_time_faculty", {
        orcid: "0000-0000-0000-0005",
        orcidConfirmedAt: at,
        orcidConfirmMethod: "email_verified",
      }),
    ];
    lensLoad(
      rows,
      {
        kind: "division",
        keyOf: new Map(["abc0001", "abc0002", "abc0004", "abc0005"].map((c) => [c, "Div X"])),
        suggestions: new Set(["abc0002", "abc0004", "abc0005"]),
      },
      ["abc0001", "abc0002", "abc0003"],
    );
    const page = await unitPage({ all: false, unitCodes: ["AA1", "AA2"], centerCodes: [], institutionCodes: [] });
    expect(h.mockLoad).toHaveBeenLastCalledWith(
      DB,
      { types: [], units: [], nih: "all" },
      expect.objectContaining({ unitCodes: ["AA1", "AA2"] }),
      "division",
      [{ value: "dept:AA1", label: "Dept A" }],
    );
    const section = page.getByTestId("orcid-coverage-by-dept-section");
    expect(section.querySelector("h2")?.textContent).toBe("By division");
    expect(headers(page, "orcid-coverage-by-dept")).toEqual([
      "Division",
      "People",
      "Coverage",
      "Asserted",
      "Without an iD",
      "Suggested iD waiting",
      "NIH-funded",
      "NIH-funded, no ORCID ↓",
      "NIH PI, no eRA",
    ]);
    expect(body(page, "orcid-coverage-by-dept")).toEqual([
      ["Div X", "4", "", "50.0%", "2", "2", "2", "1 (1 waiting)", "0"],
      ["Department level (no division)", "1", "", "0.0%", "1", "0", "1", "1 (0 waiting)", "0"],
    ]);
    const total = page.getByTestId("orcid-coverage-by-dept-total");
    expect([...total.querySelectorAll("td")].map((td) => td.textContent)).toEqual([
      "All divisions",
      "5",
      "",
      "40.0%",
      "3",
      "2",
      "3",
      "2 (1 waiting)",
      "0",
    ]);
    // Without an iD opens that list in Profiles (no type picked); the queue is off here.
    expect(total.querySelector("a")?.getAttribute("href")).toBe(
      "/edit/profiles?orcid=missing&students=1&visibility=visible",
    );
    expect(total.querySelectorAll("a")).toHaveLength(1);
    // The aggregate CSV groups by department, so it is not offered beside divisions.
    expect(page.queryByTestId("orcid-coverage-download")).toBeNull();
    expect(page.getByTestId("orcid-coverage-download-people")).toBeTruthy();
    expect(page.getByTestId("orcid-coverage-dept-filter").getAttribute("placeholder")).toBe("Filter divisions…");
    expect(getComputedText(page)).toContain("NIH-funded people without one are the outreach list.");
    expect(getComputedText(page)).toContain("Same count as the queue.");
    // Both tables show "(n waiting)", so both NIH-funded, no ORCID tips say so.
    for (const id of ["orcid-coverage-by-dept", "orcid-coverage-by-role"]) {
      const th = [...page.getByTestId(id).querySelectorAll("th[title]")].find((t) =>
        t.textContent?.includes("NIH-funded, no ORCID"),
      );
      expect(th?.getAttribute("title")).toBe(
        "The outreach list. In parentheses: how many of them have a suggested iD waiting",
      );
    }
  });

  it("the total's Suggested iD waiting opens the queue under the page's filters when the viewer can open it", async () => {
    vi.stubEnv("ORCID_LIBRARIAN_QUEUE", "on");
    h.mockUnits.mockResolvedValue({
      departments: [{ kind: "department", code: "AA1", name: "Dept A", role: "curator" }],
      divisions: [],
      centers: [],
      cores: [],
      institutions: [],
      total: 1,
    });
    lensLoad([row("abc0002", "full_time_faculty")], {
      kind: "division",
      keyOf: new Map(),
      suggestions: new Set(["abc0002"]),
    });
    const page = await unitPage({ all: false, unitCodes: ["AA1", "AA2"], centerCodes: [], institutionCodes: [] });
    const links = [...page.getByTestId("orcid-coverage-by-dept-total").querySelectorAll("a")];
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["1", "/edit/profiles?orcid=missing&students=1&visibility=visible"],
      ["1", "/edit/orcid-queue"],
    ]);
  });

  it("educational program: classes earliest first, no class year last, On file not confirmed, trainee intro", async () => {
    h.mockFacets.mockResolvedValue({
      ...FACETS,
      departments: [
        {
          value: "dept:GS1",
          label: "Graduate School",
          count: 5,
          divisions: [{ value: "div:GS2", label: "Program P (Graduate School)", count: 5 }],
        },
        ...FACETS.departments,
      ],
    });
    lensLoad(
      [
        row("abc0011", "doctoral_student"),
        row("abc0012", "doctoral_student", { orcid: "0000-0000-0000-0012" }),
        row("abc0013", "doctoral_student"),
        row("abc0014", "doctoral_student", { orcid: "0000-0000-0000-0014", orcidConfirmedAt: at }),
      ],
      {
        kind: "program",
        keyOf: new Map([
          ["abc0011", "2029"],
          ["abc0012", "2027"],
          ["abc0014", "2029"],
        ]),
        suggestions: new Set(["abc0011"]),
      },
    );
    const page = await unitPage({ all: false, unitCodes: ["GS2"], centerCodes: [], institutionCodes: [] });
    expect(h.mockLoad.mock.lastCall?.[3]).toBe("program");
    const hs = headers(page, "orcid-coverage-by-dept");
    expect(hs[0]).toBe("Class of ↑");
    expect(hs).toContain("On file, not confirmed");
    const rows = body(page, "orcid-coverage-by-dept");
    expect(rows.map((r) => r[0])).toEqual(["2027", "2029", "No class year"]);
    // Class of, People, Coverage, Asserted, Without, Waiting, On file not confirmed
    expect(rows.map((r) => r.slice(0, 7))).toEqual([
      ["2027", "1", "", "100.0%", "0", "0", "1"],
      ["2029", "2", "", "50.0%", "1", "1", "0"],
      ["No class year", "1", "", "0.0%", "1", "0", "0"],
    ]);
    expect(page.queryByTestId("orcid-coverage-filter-type")).toBeNull();
    expect(getComputedText(page)).toContain("(NOT-OD-19-109), so students without one are your list.");
    expect(getComputedText(page)).toContain("The student’s expected graduation year in the program.");
  });

  it("center: by program, sorted by people without an iD", async () => {
    lensLoad(
      [
        row("abc0021", "full_time_faculty", { orcid: "0000-0000-0000-0021" }),
        row("abc0022", "full_time_faculty"),
        row("abc0023", "full_time_faculty"),
        row("abc0024", "postdoc"),
      ],
      {
        kind: "center",
        keyOf: new Map([
          ["abc0021", "P1"],
          ["abc0022", "P2"],
          ["abc0023", "P2"],
        ]),
        suggestions: new Set(),
      },
    );
    const page = await unitPage({ all: false, unitCodes: [], centerCodes: ["CC1"], institutionCodes: [] });
    expect(h.mockLoad.mock.lastCall?.[3]).toBe("center");
    expect(page.getByTestId("orcid-coverage-by-dept-section").querySelector("h2")?.textContent).toBe("By program");
    expect(headers(page, "orcid-coverage-by-dept")[0]).toBe("Program");
    expect(headers(page, "orcid-coverage-by-dept")).toContain("Without an iD ↓");
    expect(body(page, "orcid-coverage-by-dept").map((r) => r[0])).toEqual(["P2", "No program", "P1"]);
    expect(getComputedText(page)).toContain("How many people have an ORCID iD on file, and how many more we can match.");
    expect(getComputedText(page)).not.toContain("SciENcv");
  });

  it("Cornell Ithaca: by college, no-iD columns by role, no person-type table, no NIH filter or wording", async () => {
    h.mockFacets.mockResolvedValue({
      ...FACETS,
      institutions: [...FACETS.institutions, { value: "inst:Cornell", label: "Cornell University", count: 9 }],
    });
    const ithaca = (cwid: string, role: string, orcid = false): ScholarRow => ({
      ...row(cwid, role, { primaryDepartment: "Physics", orcid: orcid ? `0000-0000-0000-${cwid.slice(-4)}` : null }),
      campus: "ithaca",
    });
    lensLoad(
      [
        ithaca("ab1", "ithaca_faculty"),
        ithaca("ab2", "ithaca_rte_faculty"),
        ithaca("ab3", "ithaca_postdoc", true),
        ithaca("ab4", "ithaca_researcher"),
        ithaca("ab5", "ithaca_emeritus"),
      ],
      {
        kind: "college",
        keyOf: new Map([
          ["ab1", "College of Engineering"],
          ["ab2", "College of Engineering"],
          ["ab3", "College of Engineering"],
          ["ab4", "Law School"],
        ]),
        suggestions: new Set(["ab4"]),
      },
    );
    const page = await unitPage({ all: false, unitCodes: [], centerCodes: [], institutionCodes: ["Cornell"] });
    expect(h.mockLoad.mock.lastCall?.[3]).toBe("college");
    expect(page.queryByTestId("orcid-coverage-by-role-section")).toBeNull();
    expect(page.queryByTestId("orcid-coverage-filter-nih")).toBeNull();
    // The column switch moves to the college table.
    expect(page.getByTestId("orcid-coverage-by-dept-section").textContent).toContain("Columns");
    expect(headers(page, "orcid-coverage-by-dept")).toEqual([
      "College",
      "People",
      "Coverage",
      "Asserted",
      "Without an iD ↓",
      "Suggested iD waiting",
      "No iD: faculty",
      "No iD: postdocs",
      "No iD: staff",
      "No iD: emeriti",
    ]);
    expect(body(page, "orcid-coverage-by-dept")).toEqual([
      ["College of Engineering", "3", "", "33.3%", "2", "0", "2", "0", "0", "0"],
      ["Law School", "1", "", "0.0%", "1", "1", "0", "0", "1", "0"],
      ["No college on file", "1", "", "0.0%", "1", "0", "0", "0", "0", "1"],
    ]);
    const text = getComputedText(page);
    expect(text).toContain("how many more we can match. College by college.");
    expect(text).not.toMatch(/NIH|eRA/);
    expect(text).toContain("The college on the person’s Cornell record.");
  });

  it("another institution: no breakdown table, the person-type table only", async () => {
    const page = await unitPage({ all: false, unitCodes: [], centerCodes: [], institutionCodes: ["II1"] });
    expect(h.mockLoad.mock.lastCall?.[3]).toBe("role");
    expect(page.queryByTestId("orcid-coverage-by-dept-section")).toBeNull();
    expect(page.getByTestId("orcid-coverage-by-role")).toBeTruthy();
    expect(page.getByTestId("orcid-coverage-download-people")).toBeTruthy();
  });

  it("a facet failure leaves today's department table", async () => {
    h.mockFacets.mockRejectedValue(new Error("facets down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const page = await unitPage({ all: false, unitCodes: ["AA1", "AA2"], centerCodes: [], institutionCodes: [] });
    expect(h.mockLoad.mock.lastCall?.[3]).toBe("department");
    expect(page.getByTestId("orcid-coverage-by-dept-section").querySelector("h2")?.textContent).toBe("By department");
  });

  /** The page as `viewer` sees it, less the library's panel. */
  const seenBy = async (viewer: object, scope: object, q: Record<string, string | string[]>) => {
    h.mockGetEditSession.mockResolvedValue(viewer);
    h.mockScope.mockResolvedValue(scope);
    const { getByTestId, unmount } = render(
      await EditOrcidCoveragePage({ searchParams: Promise.resolve(q) }),
    );
    const el = getByTestId("orcid-coverage-page");
    el.querySelector('[data-testid="orcid-coverage-matching"]')?.remove();
    // The filter bar differs on purpose: it offers each viewer what they can pick.
    el.querySelector('[data-testid="orcid-coverage-filters"]')?.remove();
    const html = el.innerHTML;
    unmount();
    return html;
  };

  it("same selection, same view: a superuser and the units' own administrator get the same page", async () => {
    lensLoad([row("abc0001", "full_time_faculty"), row("abc0002", "postdoc")], {
      kind: "unit",
      keyOf: new Map(),
      groups: [
        { value: "dept:AA1", label: "Dept A", cwids: new Set(["abc0001", "abc0002"]) },
        { value: "center:CC1", label: "Center Q", cwids: new Set(["abc0002"]) },
      ],
      suggestions: new Set(["abc0002"]),
    });
    const own = { all: false, unitCodes: ["AA1", "AA2"], centerCodes: ["CC1"], institutionCodes: [] };
    const q = { unit: ["dept:AA1", "center:CC1"], nih: "all" };
    const site = await seenBy(ADMIN, { all: true }, q);
    expect(site).toBe(await seenBy(CURATOR, own, q));
    expect(site).toContain("By unit");
  });

  it("several units: one row each, sorted by people without an iD, and a total that counts people once", async () => {
    lensLoad([row("abc0001", "full_time_faculty"), row("abc0002", "full_time_faculty")], {
      kind: "unit",
      keyOf: new Map(),
      groups: [
        { value: "div:AA2", label: "Div X (Dept A)", cwids: new Set(["abc0002"]) },
        { value: "center:CC1", label: "Center Q", cwids: new Set(["abc0001", "abc0002"]) },
      ],
      suggestions: new Set(),
    });
    const page = await unitPage({ all: false, unitCodes: ["AA2"], centerCodes: ["CC1"], institutionCodes: [] });
    expect(h.mockLoad.mock.lastCall?.[3]).toBe("unit");
    expect(page.getByTestId("orcid-coverage-by-dept-section").querySelector("h2")?.textContent).toBe("By unit");
    expect(headers(page, "orcid-coverage-by-dept")[0]).toBe("Unit");
    expect(headers(page, "orcid-coverage-by-dept")).toContain("Without an iD ↓");
    expect(body(page, "orcid-coverage-by-dept").map((r) => r.slice(0, 2))).toEqual([
      ["Center Q", "2"],
      ["Div X (Dept A)", "1"],
    ]);
    const total = page.getByTestId("orcid-coverage-by-dept-total").querySelectorAll("td");
    expect([total[0].textContent, total[1].textContent]).toEqual(["Everyone, counted once", "2"]);
    expect(page.queryByTestId("orcid-coverage-download")).toBeNull();
  });

  it("one division: no breakdown table, never its whole department's row", async () => {
    const page = await unitPage({ all: false, unitCodes: ["AA2"], centerCodes: [], institutionCodes: [] });
    expect(h.mockLoad.mock.lastCall?.[4]).toEqual([{ value: "div:AA2", label: "Div X (Dept A)" }]);
    expect(page.queryByTestId("orcid-coverage-by-dept-section")).toBeNull();
    expect(page.getByTestId("orcid-coverage-by-role")).toBeTruthy();
    expect(getComputedText(page)).toContain("NIH-funded people without one are the outreach list.");
  });

  it("a filter the page would hide stays while it is on, so it can be removed", async () => {
    h.mockFacets.mockResolvedValue({
      ...FACETS,
      departments: [{ value: "dept:MP1", label: "MD-PhD Program", count: 5, divisions: [] }],
    });
    const own = { all: false, unitCodes: ["MP1"], centerCodes: [], institutionCodes: [] };
    const typed = await unitPage(own, { type: "postdoc", nih: "all" });
    expect(h.mockLoad.mock.lastCall?.[3]).toBe("program");
    expect(typed.getByLabelText("Remove Person type: Postdoc")).toBeTruthy();
    cleanup();
    expect((await unitPage(own)).queryByTestId("orcid-coverage-filter-type")).toBeNull();
  });

  it("an ad hoc grantee gets plain counts: Profiles would not show them the same people", async () => {
    h.mockGetEditSession.mockResolvedValue(CURATOR);
    h.mockScope.mockResolvedValue({ all: true });
    const { getByTestId } = render(await EditOrcidCoveragePage({ searchParams: sp({ nih: "all" }) }));
    expect(getByTestId("orcid-coverage-tiles").querySelector('a[href^="/edit/profiles"]')).toBeNull();
    expect(getByTestId("orcid-coverage-unit-missing").tagName).toBe("SPAN");
  });

  it("no unit on screen: (n) strong, no lens columns, no total row, the loader call it always was", async () => {
    const el = render(await EditOrcidCoveragePage({ searchParams: sp({ nih: "all" }) })).getByTestId(
      "orcid-coverage-page",
    );
    const page = Object.assign(within(el), { el });
    expect(h.mockLoad).toHaveBeenLastCalledWith(DB, { types: [], units: [], nih: "all" });
    expect(headers(page, "orcid-coverage-by-dept")).not.toContain("Without an iD");
    expect(page.queryByTestId("orcid-coverage-by-dept-total")).toBeNull();
    // Dept A: f2 is NIH-funded without an iD; no strong inference.
    expect(body(page, "orcid-coverage-by-dept")[0][5]).toBe("1 (0)");
    expect(getComputedText(page)).not.toContain("waiting)");
    expect(getComputedText(page)).not.toContain("Suggested iD waiting");
  });
});

function getComputedText(page: { el: HTMLElement }): string {
  return page.el.textContent ?? "";
}
