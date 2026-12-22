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
  mockStart: vi.fn(),
  mockLeft: vi.fn(),
  mockSearched: vi.fn(),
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
  loadStartWith: h.mockStart,
}));
vi.mock("@/lib/edit/orcid-coverage-left", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/edit/orcid-coverage-left")>()),
  loadLeftPeople: h.mockLeft,
  searchedEarlyLeavers: h.mockSearched,
}));
vi.mock("@/lib/edit/manageable-units", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/edit/manageable-units")>()),
  loadManageableUnits: h.mockUnits,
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
vi.mock("@/lib/api/data-quality", async (orig) => ({
  ...(await orig<typeof import("@/lib/api/data-quality")>()),
  DATA_QUALITY_EXPORT_CAP: 5000,
  loadDataQualityFacets: h.mockFacets,
}));

import { campusSwitch, pickUnits } from "@/app/edit/orcid-coverage/filter-bar";
import EditOrcidCoveragePage from "@/app/edit/orcid-coverage/page";
import {
  buildOrcidCoverage,
  parseOrcidCoverageParams,
  pct,
  type OrcidLensInput,
  type ScholarRow,
} from "@/lib/edit/orcid-coverage";

const ADMIN = { cwid: "adm001", isSuperuser: true, isCommsSteward: false };
const sp = (o: Record<string, string> = {}) => Promise.resolve(o);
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
  h.mockStart.mockResolvedValue([]);
  h.mockLeft.mockResolvedValue([]);
  h.mockSearched.mockResolvedValue(false);
  h.mockUnits.mockResolvedValue({ departments: [], divisions: [], centers: [], cores: [], institutions: [], total: 0 });
  h.mockFacets.mockResolvedValue(FACETS);
  h.mockGetEditSession.mockResolvedValue(ADMIN);
  h.mockGrant.mockResolvedValue({ cwid: "cur001" });
  h.mockScope.mockResolvedValue({ all: true });
  lensLoad(PEOPLE, DEPT_LENS);
});

const at = new Date("2026-09-20T00:00:00Z");
const row = (cwid: string, roleCategory: string | null, over: Partial<ScholarRow> = {}): ScholarRow => ({
  cwid,
  roleCategory,
  primaryDepartment: "Dept A",
  orcid: null,
  orcidConfirmedAt: null,
  orcidConfirmMethod: null,
  ...over,
});
/** Dept A: abc0001 has an iD, abc0002 needs asking, abc0003 has a suggestion. Dept B: abc0004
 *  has an iD and a competing suggestion. */
const PEOPLE = [
  row("abc0001", "full_time_faculty", { orcid: "0000-0002-1825-0097", orcidConfirmedAt: at }),
  row("abc0002", "full_time_faculty"),
  row("abc0003", "postdoc"),
  row("abc0004", "postdoc", { primaryDepartment: "Dept B", orcid: "0000-0000-0000-001X" }),
];
const DEPT_LENS: OrcidLensInput = {
  kind: "department",
  keyOf: new Map(),
  groups: [
    { value: "dept:AA1", label: "Dept A", cwids: new Set(["abc0001", "abc0002", "abc0003"]) },
    { value: "dept:BB1", label: "Dept B", cwids: new Set(["abc0004"]) },
  ],
  suggestions: new Set(["abc0003", "abc0004"]),
  urgent: { group: { kind: "nih" }, cwids: new Set(["abc0001", "abc0002"]) },
};
/** The loader as a fold over `rows`, with the lens input the real loader would build. */
function lensLoad(rows: ScholarRow[], lens: OrcidLensInput, extra: object = {}) {
  h.mockLoad.mockImplementation(async (_db: unknown, params: ReturnType<typeof parseOrcidCoverageParams>) => ({
    ...buildOrcidCoverage(
      rows, [], [], params, null,
      [{ cwid: "abc0003", orcid: "iD-a", source: "rpm_inferred", articlesAccepted: 5, articlesRejected: 0 }],
      [], null, null, lens,
    ),
    ...extra,
  }));
}
const CURATOR = { cwid: "cur001", isSuperuser: false, isCommsSteward: false };
const OWN = { all: false, unitCodes: ["AA1", "AA2"], centerCodes: ["CC1"], institutionCodes: [] };
const open = async (q: Record<string, string | string[]> = {}) => {
  const el = render(await EditOrcidCoveragePage({ searchParams: Promise.resolve(q) })).getByTestId(
    "orcid-coverage-page",
  );
  return Object.assign(within(el), { el });
};
const unitPage = (scope: object, q: Record<string, string | string[]> = {}) => {
  h.mockGetEditSession.mockResolvedValue(CURATOR);
  h.mockScope.mockResolvedValue(scope);
  return open(q);
};
type Page = Awaited<ReturnType<typeof open>>;
/** A table's body: each row's cells as text. */
const body = (page: Page, testId: string) =>
  [...page.getByTestId(testId).querySelectorAll("tbody tr")].map((tr) =>
    [...tr.querySelectorAll("th,td")].map((c) => c.textContent),
  );
const links = (el: Element) =>
  [...el.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")]);
/** The loader's lens, table rows and options on its last call. */
const asked = () => h.mockLoad.mock.lastCall!.slice(3);
/** `pct` of nobody. */
const pct0 = pct(0, 0);
const NO_UNIT = "students=1&visibility=visible";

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

  it("loader failure → unavailable notice, page root still renders", async () => {
    h.mockLoad.mockRejectedValue(new Error("boom"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { getByTestId } = render(await EditOrcidCoveragePage({ searchParams: sp() }));
    const page = within(getByTestId("orcid-coverage-page"));
    expect(page.getByTestId("orcid-coverage-unavailable")).toBeTruthy();
    expect(page.queryByTestId("orcid-coverage-numbers")).toBeNull();
  });

  it("four numbers: the first three add up, the queue's larger count is explained, each opens its list", async () => {
    vi.stubEnv("ORCID_LIBRARIAN_QUEUE", "on");
    const page = await open();
    expect(page.getByTestId("orcid-coverage-scope").textContent).toBe(
      "Everyone at Weill Cornell Medicine.",
    );
    expect(page.queryByTestId("orcid-coverage-access")).toBeNull();
    const tile = (k: string) => page.getByTestId(`orcid-coverage-${k}`);
    expect(tile("have").textContent).toBe("50.0%Have an iD2 of 4 people");
    expect(links(tile("have"))).toEqual([["4", `/edit/profiles?${NO_UNIT}`]]);
    expect(tile("ask").textContent).toContain("1Needs asking");
    expect(links(tile("ask"))).toEqual([["See them in Profiles", `/edit/profiles?orcid=ask&${NO_UNIT}`]]);
    expect(tile("review").textContent).toContain("1Suggestion to review");
    expect(links(tile("review"))).toEqual([["Review 2 in the queue", "/edit/orcid-queue?campus=wcm"]]);
    expect(page.getByTestId("orcid-coverage-also-queued").textContent).toBe(
      "1 of them already has an iD, with another suggested",
    );
    expect(tile("urgent").textContent).toContain("1Current NIH award, no iD");
    expect(links(tile("urgent"))).toEqual([
      ["See them in Profiles", `/edit/profiles?nih=current&orcid=missing&${NO_UNIT}`],
    ]);
    // Site-wide there is nobody to compare with.
    expect(page.queryByTestId("orcid-coverage-elsewhere")).toBeNull();
    expect(page.getByTestId("orcid-coverage-era-note").textContent).toContain("linked to eRA Commons");
  });

  it("tables: a count links only where its list has the same number of people", async () => {
    vi.stubEnv("ORCID_LIBRARIAN_QUEUE", "on");
    const page = await open({ type: "any", nih: "federal" });
    expect(body(page, "orcid-coverage-by-dept")).toEqual([
      ["Dept A", "3", "33.3%", "1", "1"],
      ["Dept B", "1", "100.0%", "0", "0"],
    ]);
    expect(links(page.getByTestId("orcid-coverage-by-dept"))).toEqual([
      ["1", `/edit/profiles?unit=dept%3AAA1&nih=federal&orcid=ask&${NO_UNIT}`],
      ["1", "/edit/orcid-queue?unit=dept%3AAA1&nih=federal"],
    ]);
    // Postdocs: the queue also lists abc0004, who has an iD, so the 1 stays plain.
    expect(links(page.getByTestId("orcid-coverage-by-role"))).toEqual([
      ["1", `/edit/profiles?type=full_time_faculty&nih=federal&orcid=ask&${NO_UNIT}`],
    ]);
  });

  it("a unit with people outside the selection, and a class year, stay plain", async () => {
    lensLoad(PEOPLE, {
      ...DEPT_LENS,
      groups: DEPT_LENS.groups!.map((g) => ({ ...g, partial: true })),
    });
    expect(links((await open()).getByTestId("orcid-coverage-by-dept"))).toEqual([]);
  });

  it("no queue link when the flag is off; no Profiles link for an ad hoc grantee", async () => {
    vi.stubEnv("ORCID_LIBRARIAN_QUEUE", "off");
    expect((await open()).queryByTestId("orcid-coverage-queue-link")).toBeNull();
    cleanup();
    const page = await unitPage({ all: true });
    expect(page.el.querySelector('a[href^="/edit/profiles"]')).toBeNull();
    expect(page.queryByTestId("orcid-coverage-see-all")).toBeNull();
  });

  it("names what the default leaves out, with a link that includes them and keeps the filters", async () => {
    lensLoad(PEOPLE, DEPT_LENS, {
      leftOut: [
        { label: "Affiliated faculty", people: 1200 },
        { label: "Faculty emeritus", people: 3 },
      ],
    });
    const page = await open({ unit: "dept:AA1", nih: "any" });
    const note = page.getByTestId("orcid-coverage-left-out");
    expect(note.textContent).toBe(
      "Not counted: 1,200 affiliated faculty and 3 faculty emeritus. Include them",
    );
    expect(links(note)[0][1]).toBe("/edit/orcid-coverage?type=any&unit=dept%3AAA1&nih=any");
    cleanup();
    lensLoad(PEOPLE, DEPT_LENS);
    const every = await open({ type: "any" });
    expect(every.queryByTestId("orcid-coverage-left-out")).toBeNull();
    // Removable: back to the default.
    fireEvent.click(every.getByLabelText("Remove Person type: Everyone"));
    expect(h.mockReplace).toHaveBeenLastCalledWith("/edit/orcid-coverage?nih=all", { scroll: false });
  });

  it("start with these: name, CWID, reason, one next step; then the rest in Profiles", async () => {
    h.mockStart.mockResolvedValue([
      { cwid: "abc0002", name: "Example Person", roleCategory: "full_time_faculty", home: "Div X", year: null, urgent: true, review: false, tier: "none", sources: 0, accepted: 0 },
      { cwid: "abc0003", name: "Sample Person", roleCategory: "postdoc", home: null, year: null, urgent: false, review: true, tier: "strong", sources: 2, accepted: 5 },
    ]);
    const page = await open();
    // No campus picked: Weill Cornell Medicine shows as chosen, with no removable chip.
    expect(page.getByTestId("orcid-coverage-filters").textContent).toContain("Weill Cornell Medicine");
    expect(page.queryByLabelText("Remove Campus: Weill Cornell Medicine")).toBeNull();
    const start = page.getByTestId("orcid-coverage-start");
    expect([...start.querySelectorAll("tbody tr")].map((tr) => [...tr.children].map((c) => c.textContent))).toEqual([
      ["Example Person abc0002", "Full-time faculty", "Div X", "Current NIH award", "Add iD"],
      ["Sample Person abc0003", "Postdoc", "—", "Strong match", "Review suggestion"],
    ]);
    expect(links(start).map(([, href]) => href)).toEqual([
      "/edit/scholar/abc0002?attr=identifiers-profiles",
      // A suggestion opens in the queue (Paul, 12-18).
      "/edit/orcid-queue?q=abc0003&lookup=abc0003&open=abc0003",
      `/edit/profiles?orcid=missing&${NO_UNIT}`,
    ]);
    expect(page.getByTestId("orcid-coverage-see-all").textContent).toBe("See all 2 without an iD in Profiles");
  });

  it("Not counted reads as a sentence and keeps names capitalised", async () => {
    const { leftOutSentence } = await import("@/app/edit/orcid-coverage/page");
    expect(
      leftOutSentence([
        { label: "Affiliated faculty", people: 4896 },
        { label: "Cornell Ithaca emeritus", people: 824 },
        { label: "Faculty emeritus", people: 177 },
      ]),
    ).toBe("4,896 affiliated faculty, 824 Cornell Ithaca emeritus and 177 faculty emeritus");
    expect(leftOutSentence([{ label: "Faculty emeritus", people: 9 }])).toBe("9 faculty emeritus");
  });

  it("a failed name read loses only the names", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.mockStart.mockRejectedValue(new Error("down"));
    const page = await open();
    expect(page.getByTestId("orcid-coverage-start").textContent).toContain("Names are unavailable right now.");
    expect(page.getByTestId("orcid-coverage-have")).toBeTruthy();
  });

  it("facet failure → the numbers and the plain department table, with a notice for the filters", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.mockFacets.mockRejectedValue(new Error("facets down"));
    const page = await open({ type: "postdoc", unit: "dept:AA1", nih: "all" });
    expect(h.mockLoad).toHaveBeenCalledWith(
      DB, { types: ["postdoc"], units: ["dept:AA1"], nih: "all" }, { all: true },
      "department", [], { students: false, compare: true },
    );
    expect(page.getByTestId("orcid-coverage-have")).toBeTruthy();
    expect(page.getByTestId("orcid-coverage-filters-unavailable")).toBeTruthy();
    expect(page.queryByTestId("orcid-coverage-filters")).toBeNull();
    expect(page.getByTestId("orcid-coverage-download").getAttribute("href")).toBe(
      "/edit/orcid-coverage/export?type=postdoc&unit=dept%3AAA1&nih=all",
    );
  });

  it("legacy dept= → one muted notice; absent otherwise", async () => {
    expect((await open({ dept: "Dept A" })).getByTestId("orcid-coverage-legacy-dept").textContent).toBe(
      "A department filter from an older link was ignored. Pick it under Department.",
    );
    cleanup();
    expect((await open()).queryByTestId("orcid-coverage-legacy-dept")).toBeNull();
  });

  it("filter bar: removing a chip navigates with nih always set; Clear all resets to everyone", async () => {
    const { getByTestId } = render(
      await EditOrcidCoveragePage({
        searchParams: Promise.resolve({ type: "postdoc", unit: ["dept:AA1", "center:CC1"] }),
      }),
    );
    const page = within(getByTestId("orcid-coverage-page"));
    fireEvent.click(page.getByLabelText("Remove Person type: Postdoc"));
    // No type: back to the default person types.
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

  it("the matching panel is the library's alone, closed, with open authorship rows when fresh", async () => {
    const impact = { refreshedAt: new Date("2026-11-17T15:00:00Z"), rows: 1312, people: 2 };
    lensLoad(PEOPLE, DEPT_LENS, { impact });
    const page = await open();
    const panel = page.getByTestId("orcid-coverage-matching");
    expect(panel.hasAttribute("open")).toBe(false);
    expect(within(panel).getByTestId("orcid-coverage-waiting").textContent).toContain("1,312rows across 2 people");
    cleanup();
    for (const viewer of [{ ...CURATOR, isCommsSteward: true }, CURATOR]) {
      h.mockGetEditSession.mockResolvedValue(viewer);
      const other = await open({ unit: "dept:AA1" });
      expect(other.queryByTestId("orcid-coverage-matching")).toBeNull();
      expect(other.el.textContent).not.toMatch(/Open authorship rows|orcid_candidate/);
      cleanup();
    }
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

  it("pickUnits: the first unit leaves Both; a chosen type stays", () => {
    const sel = { nih: "all" as const, types: ["postdoc"], units: [], campus: "all" as const };
    expect(pickUnits(sel, ["dept:AA1"])).toEqual({ ...sel, units: ["dept:AA1"], campus: "wcm" });
    const one = { nih: "all" as const, types: [], units: ["dept:AA1"] };
    expect(pickUnits(one, ["dept:AA1", "center:CC1"]).units).toHaveLength(2);
  });

  it("both: the numbers once per campus, no NIH group for Cornell Ithaca, types under a campus heading, no links", async () => {
    lensLoad(
      [
        ...PEOPLE.map((p) => ({ ...p, campus: "wcm" })),
        { ...row("ab1", "ithaca_faculty"), campus: "ithaca" },
        { ...row("ab2", "ithaca_postdoc", { primaryDepartment: "Physics" }), campus: "ithaca" },
      ],
      { ...DEPT_LENS, groups: undefined },
    );
    const page = await open({ campus: "all" });
    expect(asked()).toEqual(["department", [], { students: false, compare: false }]);
    expect(page.getAllByTestId("orcid-coverage-have").map((t) => t.textContent)).toEqual([
      "50.0%Have an iD2 of 4 people",
      "0.0%Have an iD0 of 2 people",
    ]);
    expect(page.getAllByTestId("orcid-coverage-urgent")).toHaveLength(1);
    expect(body(page, "orcid-coverage-by-role").map((r) => r[0])).toEqual([
      "Weill Cornell Medicine", "Full-time faculty", "Postdoc",
      "Cornell Ithaca", "Cornell Ithaca faculty", "Cornell Ithaca postdoc",
    ]);
    // A department name both campuses have is two rows.
    expect(body(page, "orcid-coverage-by-dept").map((r) => r[0])).toEqual(
      expect.arrayContaining(["Dept A", "Dept A (Cornell Ithaca)", "Physics (Cornell Ithaca)"]),
    );
    for (const a of ["numbers", "by-role", "by-dept"])
      expect(links(page.getByTestId(`orcid-coverage-${a}`))).toEqual([]);
  });

  it("Cornell Ithaca: by college, no NIH number, filter or wording, whichever way it is picked", async () => {
    h.mockFacets.mockResolvedValue({
      ...FACETS,
      institutions: [{ value: "inst:Cornell", label: "Cornell University", count: 3 }],
    });
    const people = [
      { ...row("ab1", "ithaca_faculty"), campus: "ithaca" },
      { ...row("ab2", "ithaca_postdoc"), campus: "ithaca" },
      { ...row("ab3", "ithaca_student_grad"), campus: "ithaca" },
    ];
    lensLoad(people, { kind: "college", keyOf: new Map([["ab1", "Law School"]]), suggestions: new Set() });
    for (const page of [
      () => open({ campus: "ithaca" }),
      () => unitPage({ all: false, unitCodes: [], centerCodes: [], institutionCodes: ["Cornell"] }),
    ]) {
      const p = await page();
      expect(asked()).toEqual(["college", [], expect.objectContaining({ compare: false })]);
      expect(p.getByTestId("orcid-coverage-by-dept-section").textContent).toContain("By college");
      expect(p.queryByTestId("orcid-coverage-urgent")).toBeNull();
      expect(p.queryByTestId("orcid-coverage-filter-nih")).toBeNull();
      p.el.querySelector('[data-testid="orcid-coverage-matching"]')?.remove();
      expect(p.el.textContent).not.toMatch(/NIH|eRA/);
      expect(p.getByTestId("orcid-coverage-have").textContent).toContain("0 of 3 people");
      cleanup();
    }
    // Everyone on the page is in the list it opens: no person type narrows it.
    const p = await unitPage({ all: false, unitCodes: [], centerCodes: [], institutionCodes: ["Cornell"] });
    expect(links(p.getByTestId("orcid-coverage-ask"))[0][1]).not.toContain("type=");
  });
});

describe("/edit/orcid-coverage — units on screen", () => {
  it("the loader gets the scope; another unit in the URL is dropped, with one line saying so", async () => {
    const units = [
      { value: "dept:AA1", label: "Dept A" },
      { value: "center:CC1", label: "Center Q" },
    ];
    const params = { types: [], defaultTypes: true, units: [], nih: "all" };
    const opts = { students: false, compare: true };
    const other = await unitPage(OWN, { unit: "inst:II1", campus: "all" });
    expect(h.mockLoad).toHaveBeenLastCalledWith(DB, params, OWN, "unit", units, opts);
    expect(other.getByTestId("orcid-coverage-dropped-unit").textContent).toBe(
      "That unit is not one you administer, so this shows your own units.",
    );
    expect(other.getByTestId("orcid-coverage-scope").textContent).toBe(
      "Everyone in Dept A and Center Q.",
    );
    expect(other.getByTestId("orcid-coverage-access").textContent).toBe(
      "This page shows only the units you administer.",
    );
    cleanup();
    const own = await unitPage(OWN, { unit: "div:AA2" });
    expect(h.mockLoad).toHaveBeenLastCalledWith(
      DB, { ...params, units: ["div:AA2"] }, OWN, "unit", [{ value: "div:AA2", label: "Div X (Dept A)" }], opts,
    );
    expect(own.queryByTestId("orcid-coverage-dropped-unit")).toBeNull();
  });

  it("what each selection is broken down by", async () => {
    h.mockFacets.mockResolvedValue({
      ...FACETS,
      departments: [...FACETS.departments, { value: "dept:MP1", label: "MD-PhD Program", count: 5, divisions: [] }],
    });
    const of = async (q: Record<string, string | string[]>) => {
      await open(q);
      cleanup();
      const [lens, rows, opts] = asked();
      return [lens, rows.map((r: { value: string }) => r.value), opts.students];
    };
    expect(await of({})).toEqual(["department", ["dept:AA1", "dept:MP1"], false]);
    expect(await of({ unit: "dept:AA1" })).toEqual(["division", ["div:AA2"], false]);
    expect(await of({ unit: "center:CC1" })).toEqual(["center", [], false]);
    expect(await of({ unit: "inst:II1" })).toEqual(["role", [], false]);
    expect(await of({ unit: "dept:MP1" })).toEqual(["program", [], true]);
    expect(await of({ unit: ["dept:AA1", "dept:MP1"] })).toEqual(["unit", ["dept:AA1", "dept:MP1"], false]);
    // Divisions split the Graduate School, never the MD-PhD program.
    const divisions = (code: string) =>
      ["2", "3"].map((n) => ({ value: `div:${code}${n}`, label: `${code} ${n}`, count: 2 }));
    h.mockFacets.mockResolvedValue({
      ...FACETS,
      departments: [
        { value: "dept:MP1", label: "MD-PhD Program", count: 5, divisions: divisions("MP") },
        { value: "dept:GS1", label: "Graduate School", count: 5, divisions: divisions("GS") },
      ],
    });
    expect(await of({ unit: "dept:MP1" })).toEqual(["program", [], true]);
    expect(await of({ unit: "dept:GS1" })).toEqual(["unit", ["div:GS2", "div:GS3"], true]);
  });

  it("the comparison line: for units, never for an institution or its administrators", async () => {
    const compare = async (scope: object, q: Record<string, string> = {}) => {
      await unitPage(scope, q);
      cleanup();
      return asked()[2].compare;
    };
    expect(await compare(OWN)).toBe(true);
    expect(await compare({ all: true }, { unit: "dept:AA1" })).toBe(true);
    expect(await compare({ all: true })).toBe(false);
    expect(await compare({ all: true }, { unit: "inst:II1" })).toBe(false);
    const inst = { all: false, unitCodes: [], centerCodes: [], institutionCodes: ["II1"] };
    expect(await compare(inst)).toBe(false);
    // One institution grant is enough, whichever of their units is on screen.
    expect(await compare({ ...OWN, institutionCodes: ["II1"] }, { unit: "dept:AA1" })).toBe(false);
    lensLoad(PEOPLE, DEPT_LENS, { elsewhere: { people: 100, orcid: 71 } });
    expect((await unitPage(OWN)).getByTestId("orcid-coverage-elsewhere").textContent).toBe(
      "Rest of Weill Cornell Medicine, same filters: 71.0%",
    );
  });

  it("a student program: the next class is the urgent group, linked to the names below", async () => {
    h.mockFacets.mockResolvedValue({
      ...FACETS,
      departments: [{ value: "dept:MP1", label: "MD-PhD Program", count: 5, divisions: [] }],
    });
    lensLoad([row("ab1", "md_phd_student"), row("ab2", "md_phd_student")], {
      kind: "program",
      keyOf: new Map([["ab1", "2029"], ["ab2", "2027"]]),
      suggestions: new Set(),
      urgent: { group: { kind: "class", year: "2027" }, cwids: new Set(["ab2"]) },
    });
    const own = { all: false, unitCodes: ["MP1"], centerCodes: [], institutionCodes: [] };
    const page = await unitPage(own);
    const tile = page.getByTestId("orcid-coverage-urgent");
    expect(tile.textContent).toContain("1Class of 2027, no iD");
    expect(links(tile)).toEqual([["First in the list below", "#start"]]);
    expect(page.el.querySelector("#start")).toBeTruthy();
    expect(body(page, "orcid-coverage-by-dept").map((r) => r[0])).toEqual(["2027", "2029"]);
    expect(links(page.getByTestId("orcid-coverage-by-dept"))).toEqual([]);
    expect(page.queryByTestId("orcid-coverage-filter-type")).toBeNull();
    expect(page.el.textContent).toContain("NOT-OD-19-109");
    cleanup();
    // A filter the page would hide stays while it is on, so it can be removed.
    expect((await unitPage(own, { type: "postdoc" })).getByLabelText("Remove Person type: Postdoc")).toBeTruthy();
  });

  it("one group: no second table; someone in two units is explained", async () => {
    const groups = [{ value: "div:AA2", label: "Div X", cwids: new Set(PEOPLE.map((p) => p.cwid)) }];
    lensLoad(PEOPLE, { ...DEPT_LENS, kind: "unit", groups });
    const one = await unitPage({ ...OWN, unitCodes: ["AA2"], centerCodes: [] });
    expect(one.queryByTestId("orcid-coverage-by-dept-section")).toBeNull();
    expect(one.getByTestId("orcid-coverage-by-role")).toBeTruthy();
    expect(one.queryByTestId("orcid-coverage-download")).toBeNull();
    cleanup();
    lensLoad(PEOPLE, {
      ...DEPT_LENS,
      kind: "unit",
      groups: [...groups, { value: "center:CC1", label: "Center Q", cwids: new Set(["abc0003"]) }],
    });
    expect((await unitPage(OWN)).getByTestId("orcid-coverage-by-dept-section").textContent).toContain(
      "Someone in two of these counts in both, and once in the numbers above.",
    );
  });

  it("same selection, same view: a superuser and the units' own administrator get the same page", async () => {
    const seenBy = async (viewer: object, scope: object) => {
      h.mockGetEditSession.mockResolvedValue(viewer);
      h.mockScope.mockResolvedValue(scope);
      const { el } = await open({ unit: ["dept:AA1", "center:CC1"], nih: "all" });
      el.querySelector('[data-testid="orcid-coverage-matching"]')?.remove();
      // The filter bar differs on purpose: it offers each viewer what they can pick.
      el.querySelector('[data-testid="orcid-coverage-filters"]')?.remove();
      // So does the line naming the viewer's access (Paul, 12-18).
      el.querySelector('[data-testid="orcid-coverage-access"]')?.remove();
      const html = el.innerHTML;
      cleanup();
      return html;
    };
    const site = await seenBy(ADMIN, { all: true });
    expect(site).toBe(await seenBy(CURATOR, OWN));
    expect(site).toContain("By unit");
  });

  it("a unit administrator's own units show as chosen, not as removable chips", async () => {
    const page = await unitPage(OWN);
    const bar = within(page.getByTestId("orcid-coverage-filters"));
    expect(bar.getByTestId("orcid-coverage-filter-dept").textContent).toContain("Dept A");
    expect(bar.getByTestId("orcid-coverage-filter-center").textContent).toContain("Center Q");
    expect(bar.queryByTestId("orcid-coverage-chips")).toBeNull();
    // Unticking one keeps the others.
    fireEvent.click(bar.getByTestId("orcid-coverage-filter-center"));
    fireEvent.click(
      [...document.body.querySelectorAll('[role="checkbox"]')].find((o) => o.textContent?.includes("Center Q"))!,
    );
    expect(h.mockReplace).toHaveBeenLastCalledWith("/edit/orcid-coverage?unit=dept%3AAA1&nih=all", { scroll: false });
  });

  it("the filter bar offers only their units, no campus choice, and no site-wide headcounts", async () => {
    const page = await unitPage(OWN);
    const bar = within(page.getByTestId("orcid-coverage-filters"));
    expect(bar.queryByTestId("orcid-coverage-filter-campus")).toBeNull();
    fireEvent.click(bar.getByTestId("orcid-coverage-filter-type"));
    expect([...document.body.querySelectorAll('[role="checkbox"]')].map((o) => o.textContent)).toEqual([
      "Full-time faculty",
      "Postdoc",
    ]);
    fireEvent.click(bar.getByTestId("orcid-coverage-filter-dept"));
    expect(document.body.textContent).toContain("Div X (Dept A)");
    fireEvent.click(bar.getByTestId("orcid-coverage-filter-inst"));
    expect(document.body.textContent).not.toContain("Inst Z");
  });
});

describe("/edit/orcid-coverage — Status (Paul, 2026-12-22)", () => {
  const leaver = (cwid: string, over: object = {}) => ({
    cwid,
    type: "full_time_faculty",
    year: 2023,
    deptCode: "AA1",
    divCode: null,
    deptName: "Dept A",
    divName: null,
    orcid: false,
    review: false,
    ...over,
  });
  const LEFT = [
    leaver("x1", { orcid: true }),
    leaver("x2", { review: true }),
    leaver("x3", { type: "postdoc", deptCode: "BB1", deptName: "Dept B", year: 2021 }),
    leaver("x4", { type: "doctoral_student", deptCode: null, deptName: null, orcid: true }),
    leaver("x5", { type: "affiliated_faculty" }),
  ];
  const option = (t: string) =>
    [...document.body.querySelectorAll('[role="checkbox"]')].find((o) => o.textContent?.includes(t));
  const EVERY = ["current", "alumni", "faculty", "postdocs", "staff"];

  it("default: current people only, no status table, no extra columns; the list has counts", async () => {
    h.mockLeft.mockResolvedValue(LEFT);
    const page = await open();
    expect(page.getByTestId("orcid-coverage-status-line").textContent).toBe(
      "Current people: 2 iDs on file.",
    );
    expect(page.queryByTestId("orcid-coverage-by-status")).toBeNull();
    expect(page.queryByTestId("orcid-coverage-by-dept-left-note")).toBeNull();
    expect(page.queryByTestId("orcid-coverage-left-out")).toBeNull();
    const button = page.getByTestId("orcid-coverage-filter-status");
    expect(button.textContent).toBe("Status:Current");
    fireEvent.click(button);
    expect([...document.body.querySelectorAll('[role="checkbox"]')].map((o) => o.textContent)).toEqual([
      "Current4",
      "AlumniPhD and MD graduates1",
      "Former facultyFull-time and part-time2",
      "Former postdocs and fellows1",
      "Former academic staffThe “Non-faculty academic” person type0",
    ]);
  });

  it("every group: a rate each, a total without one, the figures at the top unchanged", async () => {
    vi.stubEnv("ORCID_LIBRARIAN_QUEUE", "on");
    h.mockLeft.mockResolvedValue(LEFT);
    const page = await open({ status: EVERY });
    expect(page.getByTestId("orcid-coverage-have").textContent).toBe("50.0%Have an iD2 of 4 people");
    expect(page.getByTestId("orcid-coverage-status-line").textContent).toBe(
      "Current people, alumni, former faculty, former postdocs and fellows and former academic staff, since 2020: 4 iDs on file.",
    );
    expect(body(page, "orcid-coverage-by-status")).toEqual([
      ["Current, Weill Cornell Medicine", "4", "2", "50.0%", "1", "1"],
      ["Alumni", "1", "1", "100.0%", "0", "0"],
      ["Former faculty", "2", "1", "50.0%", "1", "0"],
      ["Former postdocs and fellows", "1", "0", "0.0%", "0", "1"],
      ["Former academic staff", "0", "0", pct0, "0", "0"],
      ["All of these", "8", "4", "", "2", "2"],
    ]);
    // Only the former faculty suggestion: the queue lists one more current person.
    expect(links(page.getByTestId("orcid-coverage-by-status"))).toEqual([
      ["1", "/edit/orcid-queue?tab=nis"],
    ]);
    expect(page.getByTestId("orcid-coverage-by-status-section").textContent).toContain(
      "its numbers do not match these",
    );
    expect(page.getByTestId("orcid-coverage-left-out").textContent).toBe(
      "Not counted: 1 former affiliated and emeritus faculty. Include them",
    );
    expect(page.getByTestId("orcid-coverage-by-role-section").textContent).toContain(
      "By person type, current people",
    );
    expect(body(page, "orcid-coverage-by-role")[0]).toHaveLength(5);
    // The department table keeps its two columns: former employees, never alumni.
    expect(body(page, "orcid-coverage-by-dept").map((r) => r.slice(-2))).toEqual([
      ["2", "50.0%"],
      ["1", "0.0%"],
    ]);
  });

  it("the year narrows every group and names the columns; Include them keeps the status", async () => {
    h.mockLeft.mockResolvedValue(LEFT);
    const page = await open({ status: ["current", "faculty", "postdocs"], since: "2022" });
    expect(body(page, "orcid-coverage-by-status").map((r) => r.slice(0, 2))).toEqual([
      ["Current, Weill Cornell Medicine", "4"],
      ["Former faculty", "2"],
      ["Former postdocs and fellows", "0"],
      ["All of these", "6"],
    ]);
    expect(page.getByTestId("orcid-coverage-by-dept").textContent).toContain("Left since 2022");
    expect(links(page.getByTestId("orcid-coverage-left-out"))[0][1]).toBe(
      "/edit/orcid-coverage?type=any&nih=all&status=current&status=faculty&status=postdocs&since=2022",
    );
  });

  it("before 2020: says employees were not searched, until they have been", async () => {
    h.mockLeft.mockResolvedValue([...LEFT, leaver("x6", { year: 2011 })]);
    const caution = "We have not looked for iDs of faculty, postdocs or staff who left before 2020";
    const early = await open({ status: ["current", "faculty"], since: "any" });
    expect(h.mockLeft).toHaveBeenLastCalledWith(expect.anything(), 0);
    expect(early.getByTestId("orcid-coverage-status-line").textContent).toContain(", any year: ");
    expect(early.getByTestId("orcid-coverage-by-dept").textContent).toContain("Left, any year");
    expect(document.body.textContent).toContain(caution);
    cleanup();
    await open({ status: "alumni", since: "any" });
    expect(document.body.textContent).not.toContain(caution);
    cleanup();
    await open({ status: "faculty" });
    expect(document.body.textContent).not.toContain(caution);
    cleanup();
    h.mockSearched.mockResolvedValue(true);
    await open({ status: "faculty", since: "2010" });
    expect(document.body.textContent).not.toContain(caution);
  });

  it("Current unticked: only the status table, nothing about current people", async () => {
    h.mockLeft.mockResolvedValue(LEFT);
    const page = await open({ status: "alumni" });
    expect(body(page, "orcid-coverage-by-status")).toEqual([
      ["Alumni", "1", "1", "100.0%", "0", "0"],
    ]);
    for (const id of ["numbers", "by-role", "by-dept", "start", "download-people", "scope", "left-out"])
      expect(page.queryByTestId(`orcid-coverage-${id}`)).toBeNull();
    expect(page.getByTestId("orcid-coverage-status-line").textContent).toBe(
      "Alumni, since 2020: 1 iD on file.",
    );
  });

  it("both campuses: a row per campus, and Cornell Ithaca departments get a dash", async () => {
    h.mockLeft.mockResolvedValue(LEFT);
    lensLoad(
      [
        ...PEOPLE.map((p) => ({ ...p, campus: "wcm" })),
        row("ab1", "ithaca_faculty", { campus: "ithaca" }),
      ],
      { ...DEPT_LENS, groups: undefined } as never,
    );
    const page = await open({ campus: "all", status: ["current", "faculty"] });
    expect(body(page, "orcid-coverage-by-status").map((r) => r.slice(0, 2))).toEqual([
      ["Current, Weill Cornell Medicine", "4"],
      ["Current, Cornell Ithaca", "1"],
      ["Former faculty", "2"],
      ["All of these", "7"],
    ]);
    const depts = new Map(body(page, "orcid-coverage-by-dept").map((r) => [r[0], r.slice(-2)]));
    expect(depts.get("Dept A")).toEqual(["2", "50.0%"]);
    expect(depts.get("Dept A (Cornell Ithaca)")).toEqual(["—", "—"]);
  });

  it("Cornell Ithaca, or a college: Current only, the reason in the list, nothing read", async () => {
    h.mockFacets.mockResolvedValue({
      ...FACETS,
      colleges: [{ value: "college:CVM", label: "College of Veterinary Medicine", count: 2 }],
    });
    for (const q of [{ campus: "ithaca" }, { unit: "college:CVM" }] as Record<string, string>[]) {
      const page = await open({ ...q, status: EVERY });
      expect(h.mockLeft).not.toHaveBeenCalled();
      expect(page.queryByTestId("orcid-coverage-by-status")).toBeNull();
      expect(page.getByTestId("orcid-coverage-filter-campus").textContent).toBe("Campus:Cornell Ithaca");
      fireEvent.click(page.getByTestId("orcid-coverage-filter-status"));
      expect(option("Alumni")).toBeUndefined();
      expect(document.body.textContent).toContain(
        "Cornell Ithaca keeps no record of who left or graduated.",
      );
      cleanup();
    }
  });

  it("a department: alumni are left out, and the list says why", async () => {
    h.mockLeft.mockResolvedValue(LEFT);
    const page = await open({ unit: "dept:AA1", status: EVERY });
    expect(body(page, "orcid-coverage-by-status").map((r) => r.slice(0, 2))).toEqual([
      ["Current", "4"],
      ["Former faculty", "2"],
      ["Former postdocs and fellows", "0"],
      ["Former academic staff", "0"],
      ["All of these", "6"],
    ]);
    expect(page.getByTestId("orcid-coverage-status-dropped").textContent).toContain(
      "their records name a program, not a department",
    );
    fireEvent.click(page.getByTestId("orcid-coverage-filter-status"));
    expect(option("Alumni")).toBeUndefined();
  });

  it("a failed read says so; the rest of the page stands and the line claims no total", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.mockLeft.mockRejectedValue(new Error("down"));
    const page = await open({ status: ["current", "faculty"] });
    expect(page.getByTestId("orcid-coverage-by-status-section").textContent).toContain(
      "unavailable right now",
    );
    expect(page.getByTestId("orcid-coverage-status-line").textContent).toBe(
      "Current people and former faculty, since 2020.",
    );
    expect(page.getByTestId("orcid-coverage-have")).toBeTruthy();
  });

  it("the filter: ticking, unticking Current, the year, and unticking everything", async () => {
    const page = await open();
    const went = (q: string) =>
      expect(h.mockReplace).toHaveBeenLastCalledWith(`/edit/orcid-coverage?nih=all${q}`, {
        scroll: false,
      });
    fireEvent.click(page.getByTestId("orcid-coverage-filter-status"));
    fireEvent.click(option("Alumni")!);
    went("&status=current&status=alumni");
    fireEvent.click(option("Current")!);
    went("&status=alumni");
    fireEvent.change(document.querySelector('[data-testid="orcid-coverage-since"]')!, {
      target: { value: "2022" },
    });
    went("&status=alumni&since=2022");
    fireEvent.click(option("Alumni")!);
    went("&since=2022");
    expect(option("Current")!.getAttribute("aria-checked")).toBe("true");
  });

  it("a pick the view cannot count is said on the page and kept for when it can", async () => {
    h.mockLeft.mockResolvedValue(LEFT);
    const center = await open({ unit: "center:CC1", status: ["current", "alumni", "faculty"] });
    expect(center.getByTestId("orcid-coverage-status-dropped").textContent).toBe(
      "Centers and institutions keep no record of who left or graduated.",
    );
    cleanup();
    const mixed = await open({ unit: ["dept:AA1", "center:CC1"], status: ["alumni", "faculty"] });
    expect(mixed.getByTestId("orcid-coverage-by-status-section").textContent).toContain(
      "counted for departments and divisions only",
    );
    fireEvent.click(mixed.getByTestId("orcid-coverage-filter-status"));
    fireEvent.click(option("Current")!);
    expect(h.mockReplace.mock.lastCall![0]).toContain("status=current&status=alumni&status=faculty");
    cleanup();
    h.mockReplace.mockClear();
    const ithaca = await open({ campus: "ithaca", status: ["current", "faculty"] });
    fireEvent.click(ithaca.getByTestId("orcid-coverage-filter-status"));
    fireEvent.click(option("Current")!);
    expect(h.mockReplace).not.toHaveBeenCalled();
  });

  it("only former groups for a unit: the sentence names the unit, not funding or everyone", async () => {
    h.mockLeft.mockResolvedValue(LEFT);
    const page = await open({ unit: "dept:AA1", status: "faculty", nih: "current" });
    expect(page.getByTestId("orcid-coverage-scope").textContent).toBe("In Dept A.");
  });

  it("affiliated faculty count by default only where the loader says current ones do", async () => {
    h.mockLeft.mockResolvedValue(LEFT);
    lensLoad(PEOPLE, DEPT_LENS, { affiliatedByDefault: true });
    const page = await open({ unit: "dept:AA1", status: "faculty" });
    expect(body(page, "orcid-coverage-by-status")[0].slice(0, 2)).toEqual(["Former faculty", "3"]);
    expect(page.queryByTestId("orcid-coverage-left-out")).toBeNull();
  });

  it("removing the last college goes back to Cornell Ithaca, person type kept", async () => {
    h.mockFacets.mockResolvedValue({
      ...FACETS,
      colleges: [{ value: "college:CVM", label: "Veterinary", count: 2 }],
    });
    const page = await open({ unit: "college:CVM", type: "ithaca_faculty" });
    fireEvent.click(page.getByLabelText("Remove College: Veterinary"));
    expect(h.mockReplace.mock.lastCall![0]).toBe(
      "/edit/orcid-coverage?type=ithaca_faculty&nih=all&campus=ithaca",
    );
  });

  it("campusSwitch: a college's campus is Cornell Ithaca; leaving it for WCM drops the college", () => {
    const sel = { nih: "all" as const, types: [], units: ["college:CVM"], status: ["alumni" as const] };
    expect(campusSwitch(sel, "wcm")).toEqual({ ...sel, units: [], campus: "wcm" });
    expect(campusSwitch(sel, "ithaca").status).toEqual(["alumni"]);
  });
});

describe("/edit/orcid-coverage — Cornell college filter (plan Step 1)", () => {
  const COLLEGES = [
    { value: "college:CVM", label: "College of Veterinary Medicine", count: 2 },
    { value: "college:JCB", label: "Johnson College of Business", count: 1 },
    { value: "college:NONE", label: "No college on file", count: 1 },
  ];
  it("a WCM unit administrator is not offered colleges (none is theirs)", async () => {
    h.mockFacets.mockResolvedValue({ ...FACETS, colleges: COLLEGES });
    const page = await unitPage(OWN);
    expect(page.queryByTestId("orcid-coverage-filter-college")).toBeNull();
  });

  it("a College facet, and several colleges give one row each, linked to their own list", async () => {
    h.mockFacets.mockResolvedValue({ ...FACETS, colleges: COLLEGES });
    const ith = (cwid: string) => row(cwid, "ithaca_faculty", { campus: "ithaca" });
    lensLoad([ith("cv1"), ith("cv2"), ith("jb1"), ith("nc1")], {
      kind: "college",
      keyOf: new Map([
        ["cv1", "College of Veterinary Medicine"],
        ["cv2", "College of Veterinary Medicine"],
        ["jb1", "Johnson College of Business"],
        ["nc1", "No college on file"],
      ]),
      suggestions: new Set(),
    });
    const page = await open({ unit: ["college:CVM", "college:JCB", "college:NONE"], nih: "all" });
    expect(page.getByTestId("orcid-coverage-filter-college")).toBeTruthy();
    const table = page.getByTestId("orcid-coverage-by-dept");
    expect(table.textContent).toMatch(/^College/);
    const hrefs = links(table).map(([, href]) => href ?? "");
    expect(hrefs.some((u) => u.includes("unit=college%3ACVM") && !u.includes("JCB"))).toBe(true);
    expect(hrefs.some((u) => u.includes("unit=college%3AJCB") && !u.includes("CVM"))).toBe(true);
    expect(hrefs.some((u) => u.includes("unit=college%3ANONE") && !u.includes("CVM"))).toBe(true);
  });
});
