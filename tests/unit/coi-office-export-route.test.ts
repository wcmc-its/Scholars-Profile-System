/**
 * GET /edit/coi/export?tab=suggestions|companies|followthrough|dataquality —
 * the Excel export of a COI office tab (`app/edit/coi/export/route.ts`).
 *
 * Gate matrix through the REAL `canViewDashboard` / `canExportCoiTab` /
 * `canViewCoiItemLevel` (`lib/edit/dashboard-access.ts`): observers, content
 * editors and ad hoc `dash:coi` grantees never download; `coi_office` gets
 * Data quality always and the item-level tabs only with
 * `COI_OFFICE_ITEM_LEVEL` on; a superuser gets all four. Over the row ceiling
 * the export is refused (400), never truncated. The workbook is read back
 * with exceljs. Synthetic data only.
 */
import ExcelJS from "exceljs";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CoiSuggestionGroup } from "@/lib/api/coi-office";
import type { CoiCompanyRow } from "@/lib/api/coi-office-companies";
import type { CoiDataQuality, CoiDataQualityRow } from "@/lib/api/coi-office-data-quality";
import type { CoiFollowThrough, CoiFollowThroughRow } from "@/lib/api/coi-office-followthrough";

const h = vi.hoisted(() => ({
  session: vi.fn(),
  realSession: vi.fn(),
  itemLevelFlag: vi.fn(() => false),
  registry: vi.fn(async () => false),
  suggestions: vi.fn(),
  companies: vi.fn(),
  followThrough: vi.fn(),
  dataQuality: vi.fn(),
  roster: vi.fn(),
  facets: vi.fn(),
}));

vi.mock("@/lib/auth/effective-identity", () => ({ getEffectiveEditSession: h.session }));
vi.mock("@/lib/auth/session-server", () => ({ getSession: h.realSession }));
vi.mock("@/lib/auth/coi-office", () => ({
  isCoiOfficeItemLevelEnabled: h.itemLevelFlag,
  isCoiOfficeEnabled: () => true,
  isCoiOffice: async () => false,
}));
vi.mock("@/lib/auth/functional-role-authz", () => ({ registryAdmitsDashboard: h.registry }));
vi.mock("@/lib/edit/data-quality", () => ({
  isDataQualityDashboardEnabled: () => true,
  loadDataQualityScope: vi.fn(),
}));
vi.mock("@/lib/api/coi-office", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/api/coi-office")>()),
  loadAllCoiSuggestions: h.suggestions,
}));
vi.mock("@/lib/api/coi-office-companies", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/api/coi-office-companies")>()),
  loadAllCoiCompanies: h.companies,
}));
vi.mock("@/lib/api/coi-office-followthrough", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/api/coi-office-followthrough")>()),
  loadCoiFollowThrough: h.followThrough,
}));
vi.mock("@/lib/api/coi-office-data-quality", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/api/coi-office-data-quality")>()),
  loadCoiDataQuality: h.dataQuality,
}));
vi.mock("@/lib/api/data-quality", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/api/data-quality")>()),
  loadDataQualityExport: h.roster,
  loadDataQualityFacets: h.facets,
}));
vi.mock("@/lib/db", () => ({ db: { read: {}, write: {} } }));

import { GET } from "@/app/edit/coi/export/route";
import { COI_EXPORT_MAX_ROWS } from "@/lib/edit/coi-office-params";

const req = (qs: string) => new NextRequest(`http://localhost/edit/coi/export?${qs}`);

const SUPERUSER = { cwid: "su0001", isSuperuser: true, isCommsSteward: false };
const OBSERVER = { cwid: "ob0001", isSuperuser: false, isCommsSteward: false, isObserver: true };
const CONTENT_EDITOR = {
  cwid: "ce0001",
  isSuperuser: false,
  isCommsSteward: false,
  isContentEditor: true,
};
const GRANTEE = { cwid: "gr0001", isSuperuser: false, isCommsSteward: false };
const COI_OFFICE = { cwid: "co0001", isSuperuser: false, isCommsSteward: false, isCoiOffice: true };

const GROUP: CoiSuggestionGroup = {
  cwid: "abc1001",
  scholarName: "Scholar One",
  scholarTitle: "Professor of Testing",
  deptName: "Department of Examples",
  companyKey: "Examplecorp",
  entities: ["Examplecorp Inc.", "ExampleCorp"],
  canonicalEntity: "Examplecorp",
  tier: "High",
  attribution: "scholar",
  status: "new",
  feedbackReasons: ["historical"],
  nearestDisclosedEntity: "Example Holdings",
  nearestDisclosedScore: 0.72,
  hasDisclosures: false,
  daysOpen: 45,
  evidence: [
    {
      id: "1",
      pmid: "90000002",
      title: "A newer paper",
      year: 2026,
      pubDate: "2026-05-01",
      entity: "Examplecorp Inc.",
      tier: "High",
      status: "new",
      feedbackReason: null,
      sourceSentence: "s",
    },
    {
      id: "2",
      pmid: "90000001",
      title: "An older paper",
      year: 2025,
      pubDate: null,
      entity: "ExampleCorp",
      tier: "High",
      status: "new",
      feedbackReason: "historical",
      sourceSentence: "s",
    },
  ],
};

const COMPANY: CoiCompanyRow = {
  companyKey: "Examplecorp",
  name: "Examplecorp",
  variants: ["Examplecorp Inc."],
  disclosers: 2,
  undisclosed: 3,
  highPapers: 5,
  highPairs: 3,
  mediumPapers: 7,
  newest: "2026-05-01",
  newestDate: new Date("2026-05-01T00:00:00Z"),
  newestYear: 2026,
  canonical: true,
};

const FT_ROW: CoiFollowThroughRow = {
  cwid: "abc1001",
  scholarName: "Scholar One",
  deptName: "Department of Examples",
  companyKey: "Examplecorp",
  companyName: "Examplecorp",
  papers: 2,
  tier: "High",
  status: "new",
  daysOpen: 120,
  lastSeen: "2026-11-01",
  firstSeen: "2026-01-01",
  reopened: "2026-10-01",
  hasDisclosures: true,
};
const ftSection = (rows: CoiFollowThroughRow[], total = rows.length) => ({
  total,
  papers: total,
  page: 1,
  totalPages: 1,
  rows,
});
const FOLLOW_THROUGH: CoiFollowThrough = {
  ignored: ftSection([FT_ROW]),
  disclosed: ftSection([FT_ROW, FT_ROW]),
  reopened: ftSection([]),
};

const DQ_ROW: CoiDataQualityRow = {
  id: "a1",
  cwid: "abc1001",
  scholarName: "Scholar One",
  deptName: null,
  entity: "Example & Partners LLP",
  activityType: "Consulting",
  activityGroup: null,
  value: "$5,000-$9,999",
};
const dqList = (rows: CoiDataQualityRow[], total = rows.length) => ({
  total,
  page: 1,
  totalPages: 1,
  rows,
});
const DATA_QUALITY: CoiDataQuality = {
  noGroup: { total: 1, types: [{ activityType: "Consulting", rows: [DQ_ROW] }] },
  blanktype: dqList([]),
  lawfirm: dqList([DQ_ROW]),
};

async function workbook(res: Response): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await res.arrayBuffer()) as unknown as ArrayBuffer);
  return wb;
}
const header = (ws: ExcelJS.Worksheet) => (ws.getRow(1).values as unknown[]).slice(1);
const criteria = (wb: ExcelJS.Workbook) => {
  const out = new Map<string, string>();
  wb.getWorksheet("Criteria")!.eachRow((row, n) => {
    if (n > 1) out.set(String(row.getCell(1).value), String(row.getCell(2).value));
  });
  return out;
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "log").mockImplementation(() => {});
  h.itemLevelFlag.mockReturnValue(false);
  h.registry.mockResolvedValue(false);
  h.realSession.mockResolvedValue(null);
  h.suggestions.mockResolvedValue({ total: 1, groups: [GROUP] });
  h.companies.mockResolvedValue({ total: 1, rows: [COMPANY] });
  h.facets.mockResolvedValue({ roleCategories: [], departments: [], centers: [], institutions: [] });
  h.followThrough.mockResolvedValue(FOLLOW_THROUGH);
  h.dataQuality.mockResolvedValue(DATA_QUALITY);
});

const LOADER = {
  suggestions: () => h.suggestions,
  companies: () => h.companies,
  followthrough: () => h.followThrough,
  dataquality: () => h.dataQuality,
} as const;

describe("gate matrix", () => {
  const NEVER = [
    ["an observer", OBSERVER, false],
    ["a content editor", CONTENT_EDITOR, false],
    ["an ad hoc dash:coi grantee", GRANTEE, true],
  ] as const;

  describe.each(["suggestions", "companies", "followthrough", "dataquality"] as const)(
    "tab=%s",
    (tab) => {
      it.each(NEVER)("%s → 404, nothing loaded", async (_l, session, granted) => {
        h.session.mockResolvedValue(session);
        h.registry.mockResolvedValue(granted);
        h.itemLevelFlag.mockReturnValue(true);
        const res = await GET(req(`tab=${tab}`));
        expect(res.status).toBe(404);
        expect(LOADER[tab]()).not.toHaveBeenCalled();
      });

      it("a superuser → 200 xlsx", async () => {
        h.session.mockResolvedValue(SUPERUSER);
        const res = await GET(req(`tab=${tab}`));
        expect(res.status).toBe(200);
        expect(res.headers.get("content-type")).toContain("spreadsheetml");
        expect(res.headers.get("cache-control")).toBe("no-store");
        expect(res.headers.get("content-disposition")).toMatch(
          /attachment; filename="coi-[a-z-]+-\d{4}-\d{2}-\d{2}\.xlsx"/,
        );
      });

      it("coi_office with COI_OFFICE_ITEM_LEVEL on → 200", async () => {
        h.session.mockResolvedValue(COI_OFFICE);
        h.itemLevelFlag.mockReturnValue(true);
        expect((await GET(req(`tab=${tab}`))).status).toBe(200);
      });

      const itemLevel = tab !== "dataquality";
      it(`coi_office with COI_OFFICE_ITEM_LEVEL off → ${itemLevel ? 404 : 200}`, async () => {
        h.session.mockResolvedValue(COI_OFFICE);
        const res = await GET(req(`tab=${tab}`));
        expect(res.status).toBe(itemLevel ? 404 : 200);
        if (itemLevel) expect(LOADER[tab]()).not.toHaveBeenCalled();
      });
    },
  );

  it("401 with no session", async () => {
    h.session.mockResolvedValue(null);
    expect((await GET(req("tab=suggestions"))).status).toBe(401);
  });

  it("tab=overview and unknown tabs → 404, even for a superuser", async () => {
    h.session.mockResolvedValue(SUPERUSER);
    expect((await GET(req("tab=overview"))).status).toBe(404);
    expect((await GET(req("tab=bogus"))).status).toBe(404);
  });

  it("the roster CSV (tab=scholars) stays superuser-only: coi_office → 404", async () => {
    h.session.mockResolvedValue(COI_OFFICE);
    h.itemLevelFlag.mockReturnValue(true);
    expect((await GET(req("tab=scholars"))).status).toBe(404);
    expect((await GET(req(""))).status).toBe(404);
    expect(h.roster).not.toHaveBeenCalled();
  });
});

describe("row ceiling: refused, never truncated", () => {
  beforeEach(() => h.session.mockResolvedValue(SUPERUSER));
  const over = COI_EXPORT_MAX_ROWS + 1;

  it("suggestions", async () => {
    h.suggestions.mockResolvedValue({ total: over, groups: null });
    const res = await GET(req("tab=suggestions&tier=all"));
    expect(res.status).toBe(400);
    expect(await res.text()).toMatch(/20,001 .*20,000-row limit/);
    const [, , max] = h.suggestions.mock.calls[0];
    expect(max).toBe(COI_EXPORT_MAX_ROWS);
  });

  it("companies", async () => {
    h.companies.mockResolvedValue({ total: over, rows: null });
    expect((await GET(req("tab=companies"))).status).toBe(400);
  });

  it("follow-through: one list over the ceiling refuses the whole file", async () => {
    h.followThrough.mockResolvedValue({ ...FOLLOW_THROUGH, ignored: ftSection([], over) });
    expect((await GET(req("tab=followthrough"))).status).toBe(400);
    const [, , , pageSize, maxTotal] = h.followThrough.mock.calls[0];
    expect(pageSize).toBe(COI_EXPORT_MAX_ROWS);
    expect(maxTotal).toBe(COI_EXPORT_MAX_ROWS);
  });

  it("data quality", async () => {
    h.dataQuality.mockResolvedValue({ ...DATA_QUALITY, lawfirm: dqList([], over) });
    expect((await GET(req("tab=dataquality"))).status).toBe(400);
  });
});

describe("workbooks", () => {
  beforeEach(() => h.session.mockResolvedValue(SUPERUSER));

  it("suggestions: one row per scholar+company with PMIDs, then Criteria", async () => {
    const wb = await workbook(await GET(req("tab=suggestions&tier=Medium&company=example")));
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Suggestions", "Criteria"]);
    const ws = wb.getWorksheet("Suggestions")!;
    expect(header(ws)).toEqual([
      "Scholar",
      "CWID",
      "Department",
      "Title",
      "Company (as written)",
      "Canonical company",
      "Tier",
      "Attribution",
      "Status",
      "Reason",
      "Papers",
      "PMIDs",
      "Newest paper",
      "Nearest disclosed",
      "Nearest disclosed score",
      "Days open",
      "No disclosures on file",
    ]);
    expect((ws.getRow(2).values as unknown[]).slice(1)).toEqual([
      "Scholar One",
      "abc1001",
      "Department of Examples",
      "Professor of Testing",
      "Examplecorp Inc.; ExampleCorp",
      "Examplecorp",
      "High",
      "Scholar",
      "Open",
      "Historical",
      2,
      "90000002; 90000001",
      "2026-05-01",
      "Example Holdings",
      0.72,
      45,
      "Yes",
    ]);
    const c = criteria(wb);
    expect(c.get("Tab")).toBe("Suggestions");
    expect(c.get("Tier")).toBe("Medium");
    expect(c.get("Company search")).toBe("example");
    expect(c.get("Rows (Suggestions)")).toBe("1");
    expect(c.get("Viewer")).toBe("su0001");
    expect(c.get("Generated")).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("companies: the tab's columns", async () => {
    const wb = await workbook(await GET(req("tab=companies&undisclosed=1")));
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Companies", "Criteria"]);
    expect(header(wb.getWorksheet("Companies")!)).toEqual([
      "Company",
      "Also written",
      "Company key",
      "Disclose it",
      "Named, not disclosed",
      "High papers",
      "High pairs",
      "Medium papers",
      "Newest paper",
    ]);
    expect(criteria(wb).get("Only companies named without a disclosure")).toBe("Yes");
  });

  it("follow-through: the three lists as three sheets", async () => {
    const wb = await workbook(await GET(req("tab=followthrough&days=180")));
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      "No response",
      "Later disclosed",
      "Reopened",
      "Criteria",
    ]);
    expect(wb.getWorksheet("No response")!.rowCount).toBe(2);
    expect(wb.getWorksheet("Later disclosed")!.rowCount).toBe(3);
    expect(header(wb.getWorksheet("Reopened")!)).toContain("Status now");
    expect(criteria(wb).get("No response after")).toBe("180 days open with no response");
    expect(h.followThrough.mock.calls[0][1].days).toBe(180);
  });

  it("data quality: the three checks as three sheets", async () => {
    const wb = await workbook(await GET(req("tab=dataquality")));
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      "No group",
      "Blank type",
      "Possible law firm",
      "Criteria",
    ]);
    expect(header(wb.getWorksheet("No group")!)).toEqual([
      "Activity type",
      "Scholar",
      "CWID",
      "Department",
      "Company",
      "Value range",
    ]);
    expect(wb.getWorksheet("Possible law firm")!.getRow(2).getCell(5).value).toBe(
      "Example & Partners LLP",
    );
  });

  it("names the real viewer under View as", async () => {
    h.session.mockResolvedValue({ ...SUPERUSER, cwid: "tg0001" });
    h.realSession.mockResolvedValue({ cwid: "su0001" });
    const wb = await workbook(await GET(req("tab=dataquality")));
    expect(criteria(wb).get("Viewer")).toBe("su0001 (viewing as tg0001)");
  });
});

describe("filters carried through", () => {
  it("suggestions: every filter reaches the loader; page is ignored", async () => {
    h.session.mockResolvedValue(SUPERUSER);
    await GET(
      req(
        "tab=suggestions&tier=all&status=dismissed&reason=invalid&unit=dept:D1&company=ex&ckey=Examplecorp&from=2020&to=2024&lead=1&disclosures=none&students=1&sort=company&dir=asc&page=7",
      ),
    );
    const [, params] = h.suggestions.mock.calls[0];
    expect(params).toMatchObject({
      tier: "all",
      status: "dismissed",
      reason: "invalid",
      unitValues: ["dept:D1"],
      company: "ex",
      companyKey: "Examplecorp",
      yearFrom: 2020,
      yearTo: 2024,
      leadership: true,
      disclosures: "none",
      includeStudents: true,
      sort: "company",
      dir: "asc",
    });
  });

  it("suggestions: Criteria names the department / division, not its code", async () => {
    h.session.mockResolvedValue(SUPERUSER);
    h.facets.mockResolvedValue({
      roleCategories: [],
      departments: [
        {
          value: "dept:D1",
          label: "Department of Examples",
          count: 3,
          divisions: [{ value: "div:V1", label: "Sample Division", count: 1 }],
        },
      ],
      centers: [],
      institutions: [],
    });
    const wb = await workbook(
      await GET(req("tab=suggestions&unit=dept:D1&unit=div:V1&unit=dept:ZZ")),
    );
    expect(criteria(wb).get("Department / division")).toBe(
      "Department of Examples; Sample Division (Department of Examples); dept:ZZ",
    );
  });

  it("suggestions: no unit filter skips the facet load", async () => {
    h.session.mockResolvedValue(SUPERUSER);
    const wb = await workbook(await GET(req("tab=suggestions")));
    expect(h.facets).not.toHaveBeenCalled();
    expect(criteria(wb).get("Department / division")).toBe("All");
  });

  it("suggestions: students & alumni stay out for coi_office even when asked for", async () => {
    h.session.mockResolvedValue(COI_OFFICE);
    h.itemLevelFlag.mockReturnValue(true);
    await GET(req("tab=suggestions&students=1"));
    expect(h.suggestions.mock.calls[0][1].includeStudents).toBe(false);
  });

  it("companies: search, tier, sort", async () => {
    h.session.mockResolvedValue(SUPERUSER);
    await GET(req("tab=companies&q=exa&tier=all&sort=medium&dir=asc&page=3"));
    const [, params, max] = h.companies.mock.calls[0];
    expect(params).toMatchObject({ q: "exa", tier: "all", sort: "medium", dir: "asc" });
    expect(max).toBe(COI_EXPORT_MAX_ROWS);
  });
});
