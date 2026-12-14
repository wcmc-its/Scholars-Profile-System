/**
 * Reports 3 / 4 / 6 `.xlsx` downloads: the shared gate (401, 400, 403 logged,
 * kind fallback), report 4's workbook for the page's date, and report 3's
 * filters round-tripping from the page's link to the route's rows.
 */
import ExcelJS from "exceljs";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  identity: vi.fn(),
  deny: vi.fn(),
  ctx: vi.fn(),
  grants: vi.fn(),
  pubs: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ db: { read: {}, write: {} }, prisma: {} }));
vi.mock("@/lib/edit/request", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/request")>()),
  resolveEditIdentity: h.identity,
}));
vi.mock("@/lib/edit/authz", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/authz")>()),
  logEditDenial: h.deny,
}));
vi.mock("@/lib/edit/cancer-center-reports", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/cancer-center-reports")>()),
  loadReportsContext: h.ctx,
}));
vi.mock("@/lib/edit/cancer-center-grants-report", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/cancer-center-grants-report")>()),
  loadCenterActiveGrants: h.grants,
}));
vi.mock("@/lib/edit/cancer-center-publications-report", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/cancer-center-publications-report")>()),
  loadUnitPublicationsReport: h.pubs,
}));
vi.mock("@/lib/api/search-flags", () => ({ resolveSearchPubsTranslationalStageFacet: () => false }));

import { GET as grantsGET } from "@/app/api/edit/reports/grants/route";
import { GET as pubsGET } from "@/app/api/edit/reports/publications/route";
import { publicationsFilterQuery } from "@/lib/edit/publications-report-filter";

const req = (path: string, qs: string) => new NextRequest(`http://localhost/api/edit/reports/${path}?${qs}`);

async function sheet(res: Response, name: string) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await res.arrayBuffer());
  const ws = wb.getWorksheet(name)!;
  return ws.getSheetValues().slice(1).map((r) => (r as unknown[]).slice(1));
}

function pub(pmid: string, year: number, roles: string[]) {
  return {
    pmid,
    title: `<i>Paper</i> ${pmid}`,
    journal: "J",
    journalAbbrev: "J",
    year,
    matchedJournalTitle: "Journal",
    impactScore1: 5,
    impactScore2: null,
    categoryName: null,
    quartile: "Q1",
    categoryRank: null,
    impactScore: 70,
    impactJustification: null,
    synopsis: null,
    authorRoleCategories: roles,
    unitAuthors: [{ cwid: "aaa1001", name: "Ann Author", slug: "ann-author" }],
    translationalStage: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.identity.mockResolvedValue({ session: { cwid: "cur0001" }, realCwid: "cur0001" });
  h.ctx.mockResolvedValue({ unit: { name: "Test Center" } });
  h.grants.mockResolvedValue([
    {
      cwid: "aaa1001",
      piName: "Ann Author",
      title: "A study",
      sponsor: "NCI",
      role: "PI",
      startDate: new Date("2025-01-01T00:00:00Z"),
      endDate: new Date("2027-12-31T00:00:00Z"),
      isNew: false,
      awardNumber: "5 R01 CA123456-04",
      otherMembers: ["Bo Faculty"],
    },
  ]);
  h.pubs.mockResolvedValue({
    rows: [pub("1", 2024, ["full_time_faculty"]), pub("2", 2023, ["postdoc"]), pub("3", 2024, ["postdoc"])],
  });
});

describe("unit report downloads — gate", () => {
  it("401 without a session", async () => {
    h.identity.mockResolvedValue(null);
    expect((await grantsGET(req("grants", "center=CC"))).status).toBe(401);
  });

  it("400 without a unit, and for the all-cores roll-up", async () => {
    expect((await grantsGET(req("grants", ""))).status).toBe(400);
    expect((await pubsGET(req("publications", "center=all&kind=core"))).status).toBe(400);
  });

  it("403 and a logged denial when the page's gate refuses", async () => {
    h.ctx.mockResolvedValue(null);
    expect((await grantsGET(req("grants", "center=CC"))).status).toBe(403);
    expect(h.deny).toHaveBeenCalledWith(expect.objectContaining({ actorCwid: "cur0001", targetEntityId: "CC" }));
  });

  it("a kind the report does not serve falls back to center; one it serves is honoured", async () => {
    await grantsGET(req("grants", "center=CC&kind=department"));
    expect(h.ctx).toHaveBeenLastCalledWith("CC", expect.anything(), expect.anything(), "center");
    await pubsGET(req("publications", "center=N1&kind=department"));
    expect(h.ctx).toHaveBeenLastCalledWith("N1", expect.anything(), expect.anything(), "department");
  });
});

describe("report 4 workbook", () => {
  it("holds the page's grants for the requested date, with Criteria", async () => {
    const res = await grantsGET(req("grants", "center=CC&asOf=2026-06-30"));
    expect(res.status).toBe(200);
    expect(h.grants.mock.calls[0][1]).toMatchObject({
      from: new Date("2026-06-30T00:00:00.000Z"),
      to: new Date("2026-06-30T00:00:00.000Z"),
    });
    const rows = await sheet(res.clone(), "Grants");
    expect(rows[0]).toEqual(["Investigator", "CWID", "Award number", "Project title", "Sponsor", "Role", "Start date", "End date", "New in period", "Also on this grant"]);
    expect(rows[1].slice(0, 5)).toEqual(["Ann Author", "aaa1001", "5 R01 CA123456-04", "A study", "NCI"]);
    expect(rows[1][9]).toBe("Bo Faculty");
    expect((await sheet(res, "Criteria")).flat()).toContain("2026-06-30");
  });
});

describe("report 3 workbook", () => {
  it("applies the page's filters from the download link, and strips title markup", async () => {
    const qs = publicationsFilterQuery({ roles: new Set(["postdoc"]), stages: new Set(), years: new Set(["2024"]) });
    const res = await pubsGET(req("publications", `center=CC&${qs}`));
    expect(res.status).toBe(200);
    const rows = await sheet(res, "Publications");
    expect(rows.slice(1).map((r) => r[0])).toEqual(["3"]);
    expect(rows[1][1]).toBe("Paper 3");
  });

  it("no filters: every row", async () => {
    const rows = await sheet(await pubsGET(req("publications", "center=CC")), "Publications");
    expect(rows.length - 1).toBe(3);
  });
});
