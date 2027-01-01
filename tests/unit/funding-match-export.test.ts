/** The funding match download: whose matches it holds, what it leaves out, and the record of it. */
import { readFileSync } from "node:fs";

import ExcelJS from "exceljs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  identity: vi.fn(), scope: vi.fn(), view: vi.fn(), audit: vi.fn(), scholars: vi.fn(), superuser: vi.fn(),
}));
vi.mock("@/lib/edit/request", async () => {
  const { NextResponse } = await import("next/server");
  return {
    resolveEditIdentity: m.identity,
    logEditFailure: vi.fn(),
    editError: (status: number, error: string) => NextResponse.json({ error }, { status }),
  };
});
vi.mock("@/lib/auth/superuser", () => ({ isSuperuser: m.superuser }));
vi.mock("@/lib/edit/authz", () => ({ logEditDenial: vi.fn() }));
vi.mock("@/lib/edit/audit", () => ({ appendAuditRow: m.audit }));
vi.mock("@/lib/funding/unit-scope", () => ({ loadFundingScope: m.scope }));
vi.mock("@/lib/funding/unit-view.server", () => ({ loadUnitView: m.view }));
vi.mock("@/lib/db", () => ({ db: { read: { scholar: { findMany: m.scholars } }, write: {} } }));

import { GET } from "@/app/api/edit/funding-insights/export/route";
import type { UnitGrant, UnitMatch, UnitView } from "@/lib/funding/unit-view";

const match = (cwid: string, why: string | null, flag: string | null = null): UnitMatch => ({ cwid, opp: "g1", why, flag });
const grant = (o: Partial<UnitGrant>): UnitGrant => ({
  id: "g1", title: "A grant", sponsor: "Example Foundation", url: "https://example.org/call", due: "2027-03-01",
  dueKind: "application", dueStep: null, dueTime: null, dueRequired: null, subject: null, forecast: false, allYear: false, federal: false, limited: false, wcmLimit: null,
  wcmDeadline: null, area: null, amount: 50_000, about: "Asthma research.", who: "", checkWho: false, broad: false,
  also: [], strong: [], look: [], ...o,
});
const person = (name: string, sort: string) => ({
  name, sort, slug: "x", title: "Professor of Medicine", department: "Medicine", division: "Allergy", units: [0],
});
const VIEW: UnitView = {
  units: ["Allergy"],
  people: { ann: person("Ann Lee", "lee"), bob: person("Bob Ray", "ray") },
  grants: [
    grant({ id: "b", title: "A broad call", broad: true, strong: [match("ann", "Runs a training program")] }),
    grant({
      title: "=HYPERLINK(1)",
      strong: [match("bob", "Leads an asthma trial", "Professor: check the time limit")],
      look: [match("ann", "Asthma papers"), match("bob2", null)],
    }),
    grant({ id: "n", title: "Nobody has read this", look: [match("ann", null)] }),
  ],
  read: 3, total: 3, unmatched: false, sent: [],
};

const sheets = async (res: Response) => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await res.arrayBuffer());
  return wb;
};
const table = (ws: ExcelJS.Worksheet) => {
  // ExcelJS counts rows and columns from 1, so each list starts with a hole.
  const [head, ...rows] = (ws.getSheetValues().slice(1) as ExcelJS.CellValue[][]).map((r) => r.slice(1));
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
};

beforeEach(() => {
  vi.resetAllMocks();
  m.identity.mockResolvedValue({ session: { cwid: "adm1", isSuperuser: false }, realCwid: "adm1", impersonatedCwid: null });
  m.scope.mockResolvedValue([{ name: "Allergy", cwids: ["ann", "bob"] }]);
  m.view.mockResolvedValue(VIEW);
  m.superuser.mockResolvedValue(true);
  m.scholars.mockResolvedValue([{ cwid: "ann" }, { cwid: "eve" }]);
});

describe("who gets which people", () => {
  it("gives a unit's administrator their own scope, and never reads the whole school", async () => {
    expect((await GET()).status).toBe(200);
    expect(m.scope.mock.calls[0][0]).toBe("adm1");
    expect(m.view.mock.calls[0][0]).toEqual([{ name: "Allergy", cwids: ["ann", "bob"] }]);
    expect(m.scholars).not.toHaveBeenCalled();
  });
  it("gives a superuser the whole school", async () => {
    m.identity.mockResolvedValue({ session: { cwid: "sup1", isSuperuser: true }, realCwid: "sup1", impersonatedCwid: null });
    expect((await GET()).status).toBe(200);
    expect(m.view.mock.calls[0][0]).toEqual([{ name: "Whole school", cwids: ["ann", "eve"] }]);
  });
  it("refuses someone with no unit, and someone signed out, before reading any match", async () => {
    m.scope.mockResolvedValue([]);
    expect((await GET()).status).toBe(404);
    m.identity.mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
    expect(m.view).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });
});

describe("View as", () => {
  it("gives an observer viewing as a chair no file", async () => {
    m.superuser.mockResolvedValue(false);
    m.identity.mockResolvedValue({ session: { cwid: "chair", isSuperuser: false }, realCwid: "obs1", impersonatedCwid: "chair" });
    expect((await GET()).status).toBe(403);
    expect(m.view).not.toHaveBeenCalled();
  });
});

describe("the record", () => {
  it("saves the real person, who they viewed as, the units and the row count, and no names", async () => {
    m.identity.mockResolvedValue({ session: { cwid: "chair", isSuperuser: false }, realCwid: "sup1", impersonatedCwid: "chair" });
    await GET();
    expect(m.scope.mock.calls[0][0]).toBe("chair");
    expect(m.audit.mock.calls[0][1]).toMatchObject({
      actorCwid: "sup1", impersonatedCwid: "chair", action: "funding_match_export", targetEntityType: "funding_match",
      afterValues: { units: ["Allergy"], rows: 3 },
    });
  });
  it("gives no file when the record can't be written", async () => {
    m.audit.mockRejectedValue(new Error("down"));
    expect((await GET()).status).toBe(500);
  });
  it("is accepted by both places each ENUM is listed", () => {
    const enums = [...readFileSync("scripts/sql/audit-log.sql", "utf8").matchAll(/ENUM\('[^)]*\)/g)].map((x) => x[0]);
    expect(enums.filter((e) => e.includes("'funding_match_export'"))).toHaveLength(2);
    expect(enums.filter((e) => e.includes("'funding_match'"))).toHaveLength(2);
  });
});

describe("the file", () => {
  it("has one row for each match with a reason: by name, broad calls last", async () => {
    const rows = table((await sheets(await GET())).getWorksheet("Matches")!);
    expect(rows.map((r) => [r.Name, r.Section, r.Fit, r.Reason])).toEqual([
      ["Ann Lee", "Main list", "Worth a look", "Asthma papers"],
      ["Ann Lee", "Broad calls", "Strong fit", "Runs a training program"],
      ["Bob Ray", "Main list", "Strong fit", "Leads an asthma trial"],
    ]);
    expect(rows[2]).toMatchObject({
      CWID: "bob", Title: "Professor of Medicine", Department: "Medicine", Division: "Allergy", "Career stage": "Professor: check the time limit",
      "Top amount": 50_000, "Date is for": "Application", Due: new Date("2027-03-01T00:00:00Z"),
      Link: { text: "https://example.org/call", hyperlink: "https://example.org/call" },
    });
  });
  it("keeps a title that starts with = as text", async () => {
    const wb = await sheets(await GET());
    expect(table(wb.getWorksheet("Grants")!).map((r) => r.Grant)).toEqual(["A broad call", "=HYPERLINK(1)"]);
    expect(wb.getWorksheet("Grants")!.getCell("A3").type).toBe(ExcelJS.ValueType.String);
  });
});
