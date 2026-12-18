/**
 * Report 30's download: the workbook (`lib/edit/cancer-trials-xlsx.ts`) and the
 * route's refusals. Every person, trial and count here is invented.
 */
import ExcelJS from "exceljs";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ gate: vi.fn(), load: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: { read: {}, write: {} }, prisma: {} }));
vi.mock("@/lib/edit/unit-report-xlsx", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/unit-report-xlsx")>()),
  gateUnitReportDownload: h.gate,
}));
vi.mock("@/lib/edit/cancer-trials-accrual", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/cancer-trials-accrual")>()),
  loadAccrualData: h.load,
}));

import { GET } from "@/app/api/edit/reports/cancer-clinical-trials/route";
import { parseOpenTrialsParams } from "@/lib/edit/cancer-open-trials";
import {
  parseAccrualParams,
  type AccrualData,
  type PersonFacts,
} from "@/lib/edit/cancer-trials-accrual";
import { buildCancerTrialsWorkbook } from "@/lib/edit/cancer-trials-xlsx";

const person = (cwid: string, dept: string) => ({
  cwid,
  name: `Person ${cwid}`,
  deptName: dept,
  deptCode: dept,
  divCode: null,
});
const fact: PersonFacts = {
  arrived: 2010,
  md: true,
  title: null,
  divName: null,
  left: null,
  ended: null,
};
const trial = (n: string, type: string, m12: number) => ({
  protocolNumber: n,
  nctId: null,
  title: `Trial ${n}`,
  type,
  sponsorType: "Industrial",
  team: "Breast",
  dept: "Dept X",
  div: null,
  pi: { name: "Person a1", cwid: "a1" },
  opened: "2024-03-01",
  target: 20,
  total: 5,
  m12,
  m6: 1,
  m1: 0,
});

/** `extra` physicians in Dept X, one subject each in 2025. */
function data(extra = 0): AccrualData {
  const ids = ["a1", "b2", ...Array.from({ length: extra }, (_, i) => `z${i}`)];
  const people = new Map(ids.map((c) => [c, person(c, c === "b2" ? "Dept Y" : "Dept X")]));
  return {
    portfolio: {
      dataDate: "2026-10-14",
      trials: [trial("P-1", "Treatment", 4), trial("P-2", "Supportive", 2)],
    },
    accrual: {
      dataDate: "2026-11-30",
      rows: [
        { cwid: "a1", name: null, year: 2025, subjects: 10 },
        { cwid: "b2", name: null, year: 2026, subjects: 4 },
        ...ids.slice(2).map((c) => ({ cwid: c, name: null, year: 2025, subjects: 1 })),
      ],
    },
    team: {
      dataDate: "2026-11-30",
      rows: [
        { team: "BREAST", cwid: "a1", name: null, year: 2025, subjects: 7 },
        { team: "GU", cwid: "b2", name: null, year: 2026, subjects: 4 },
      ],
    },
    awards: null,
    faculty: [...people.values()],
    people,
    facts: new Map(ids.map((c) => [c, fact])),
  } as unknown as AccrualData;
}

const opts = {
  kind: "center" as const,
  code: "c1",
  unitName: "Center One",
  physiciansOn: true,
  generatedAt: new Date("2026-12-18T00:00:00Z"),
};
const params = (qs: string) => {
  const sp = new URLSearchParams(qs);
  return {
    subunit: sp.get("subunit") ?? "",
    open: parseOpenTrialsParams(sp),
    accrual: parseAccrualParams(sp),
  };
};
async function book(d: AccrualData, qs = "", o: Partial<typeof opts> = {}) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await buildCancerTrialsWorkbook(d, params(qs), { ...opts, ...o })) as never);
  return wb;
}
const rows = (ws: ExcelJS.Worksheet | undefined) =>
  ws!
    .getSheetValues()
    .slice(1)
    .map((r) => (Array.isArray(r) ? r.slice(1) : []));
const criterion = (wb: ExcelJS.Workbook, k: string) =>
  rows(wb.getWorksheet("Criteria")).find((r) => r[0] === k)?.[1];

describe("buildCancerTrialsWorkbook", () => {
  it("open trials follow the page's filters (Treatment by default)", async () => {
    const wb = await book(data());
    expect(
      rows(wb.getWorksheet("Open trials"))
        .slice(1)
        .map((r) => r[0]),
    ).toEqual(["P-1"]);
    expect(rows((await book(data(), "protocol=all")).getWorksheet("Open trials"))).toHaveLength(3);
  });

  it("accrual by team: each team, the rest as 'In no team table', and a second table when someone is left out", async () => {
    const r = rows((await book(data())).getWorksheet("Accrual by team"));
    // Columns: team, 2019..2026, total.
    expect(r.map((x) => [x[0], x[9]])).toEqual([
      ["Subject's disease team", "Total"],
      ["Breast", 7],
      ["Genitourinary (GU)", 4],
      ["In no team table", 3],
      ["All treatment trials", 14],
    ]);
    const left = await book(data(), "leave=a1");
    const lr = rows(left.getWorksheet("Accrual by team"));
    expect(lr.at(-1)).toEqual(["All treatment trials", 0, 0, 0, 0, 0, 0, 0, 4, 4]);
    expect(criterion(left, "Accrual by team: left out")).toBe("Person a1");
  });

  it("the physicians sheet is included up to the cap and withheld above it, never cut short", async () => {
    const small = await book(data(48));
    expect(rows(small.getWorksheet("Physicians"))).toHaveLength(51);
    const big = rows((await book(data(49))).getWorksheet("Physicians"));
    expect(big).toHaveLength(1);
    expect(String(big[0][0])).toMatch(/^51 treating physicians.*withheld above 50/);
  });

  it("no physicians sheet while the switch is off; a department keeps its own people", async () => {
    expect(
      (await book(data(), "", { physiciansOn: false })).getWorksheet("Physicians"),
    ).toBeUndefined();
    const y = await book(data(), "subunit=Dept Y");
    expect(
      rows(y.getWorksheet("Physicians"))
        .slice(1)
        .map((r) => r[1]),
    ).toEqual(["b2"]);
    expect(criterion(y, "Department")).toBe("Dept Y");
  });

  it("criteria name each rollup", async () => {
    const wb = await book(data());
    expect(criterion(wb, "Open trials: counted by")).toMatch(/trial's department/);
    expect(criterion(wb, "Accrual by team: counted by")).toMatch(/subject's disease team/);
    expect(criterion(wb, "Physicians: counted by")).toMatch(/treating physician's department/);
  });
});

describe("GET /api/edit/reports/cancer-clinical-trials", () => {
  const req = () =>
    new NextRequest("http://localhost/api/edit/reports/cancer-clinical-trials?center=c1");
  const ok = (session: object) => ({
    ok: true,
    code: "c1",
    kind: "center",
    ctx: { unit: { name: "Center One" } },
    session,
  });
  beforeEach(() => {
    vi.stubEnv("REPORT_CANCER_TRIALS", "on");
    h.load.mockResolvedValue(data());
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it("is not found while the report is off, before the gate", async () => {
    vi.stubEnv("REPORT_CANCER_TRIALS", "");
    expect((await GET(req())).status).toBe(404);
    expect(h.gate).not.toHaveBeenCalled();
  });

  it("passes the gate's refusal through", async () => {
    h.gate.mockResolvedValue({ ok: false, response: new Response(null, { status: 403 }) });
    expect((await GET(req())).status).toBe(403);
  });

  it("is not found under a View as session a non-superuser started", async () => {
    h.gate.mockResolvedValue(ok({ sensitiveDashboardsBlocked: true }));
    expect((await GET(req())).status).toBe(404);
    expect(h.load).not.toHaveBeenCalled();
  });

  it("sends the workbook", async () => {
    h.gate.mockResolvedValue(ok({}));
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toMatch(
      /Cancer clinical trials Center One \d{4}-\d{2}-\d{2}\.xlsx/,
    );
  });
});
