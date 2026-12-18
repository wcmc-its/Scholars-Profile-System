/**
 * Report 30's Accrual and Physicians numbers. Every person and count here is
 * invented.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: { read: {}, write: {} } }));

import {
  accrualCells,
  facultyRows,
  NO_TEAM_TABLE,
  parseAccrualParams,
  parsePhysiciansParams,
  physicianRows,
  sumCells,
  topPhysicians,
  type AccrualData,
  type PersonFacts,
} from "@/lib/edit/cancer-trials-accrual";
import { summaryScope } from "@/lib/edit/cancer-trials-summary";

const p = (cwid: string, dept: string) => ({ cwid, name: cwid.toUpperCase(), deptName: dept, deptCode: dept, divCode: null });
const fact: PersonFacts = { arrived: 2010, md: true, title: null, divName: null, left: null, ended: null };
const D = {
  portfolio: null,
  awards: null,
  accrual: {
    dataDate: "2026-11-30",
    rows: [
      { cwid: "a1", name: null, year: 2025, subjects: 10 },
      { cwid: "a1", name: null, year: 2018, subjects: 3 },
      { cwid: "b2", name: null, year: 2026, subjects: 4 },
      { cwid: null, name: "Roe, Ray", year: 2024, subjects: 2 },
      { cwid: null, name: null, year: 2025, subjects: 50 },
    ],
  },
  team: {
    dataDate: "2026-11-30",
    rows: [
      { team: "BREAST", cwid: "a1", name: null, year: 2025, subjects: 6 },
      { team: "GU", cwid: "a1", name: null, year: 2025, subjects: 3 },
      { team: "GU", cwid: "b2", name: null, year: 2026, subjects: 4 },
      { team: "GU", cwid: null, name: null, year: 2025, subjects: 8 },
    ],
  },
  faculty: [p("a1", "X"), p("c3", "X")],
  people: new Map([["a1", p("a1", "X")], ["b2", p("b2", "Y")], ["c3", p("c3", "X")]]),
  facts: new Map([["a1", fact], ["b2", { ...fact, left: "2026-02" }], ["c3", fact]]),
} as unknown as AccrualData;
const center = summaryScope("center", "", "", "");

describe("accrualCells", () => {
  const cells = accrualCells(D, center);
  it("team rows, plus the rest of each physician-year as 'no team table'; no '#' rows, nothing before 2019", () => {
    expect(sumCells(cells, (c) => c.team === "GU")).toBe(7);
    expect(sumCells(cells, (c) => c.team === NO_TEAM_TABLE)).toBe(1 + 2);
    expect(sumCells(cells)).toBe(10 + 4 + 2);
  });
  it("a department keeps its own physicians", () => {
    expect(sumCells(accrualCells(D, summaryScope("center", "", "", "Y")))).toBe(4);
  });
  it("top physicians by subjects", () => {
    expect(topPhysicians(cells, 2)).toEqual([{ key: "a1", n: 10 }, { key: "b2", n: 4 }]);
  });
});

describe("physicianRows and facultyRows", () => {
  it("one row per physician since 2019, unmatched names written given name first", () => {
    const rows = physicianRows(D, center);
    expect(rows.map((r) => [r.name, r.total, r.left])).toEqual([
      ["A1", 10, null],
      ["B2", 4, "2026-02"],
      ["Ray Roe", 2, null],
    ]);
    expect(rows[0].years).toEqual([0, 0, 0, 0, 0, 0, 10, 0]);
  });
  it("never enrolled counts the whole file; recent = last four years", () => {
    const f = facultyRows(D, summaryScope("center", "", "", "X"));
    expect(f.map((x) => [x.cwid, x.ever, x.recent, x.thisYear])).toEqual([
      ["a1", true, true, false],
      ["c3", false, false, false],
    ]);
  });
});

describe("params", () => {
  it("accrual: list and at most three left out", () => {
    const x = parseAccrualParams(new URLSearchParams("lt=GU&ly=2025&lw=1&leave=a&leave=b&leave=c&leave=d"));
    expect(x.list).toEqual({ team: "GU", year: 2025, key: null, without: true });
    expect(x.leave).toEqual(["a", "b", "c"]);
    expect(parseAccrualParams(new URLSearchParams("")).list).toBeNull();
  });
  it("physicians: unknown values fall back", () => {
    expect(parsePhysiciansParams(new URLSearchParams("phys=zzz&who=x&names=ever~nope"))).toEqual({
      subunit: "",
      phys: "",
      who: "md",
      arrive: null,
      names: null,
    });
    expect(parsePhysiciansParams(new URLSearchParams("phys=2025&who=all&names=year~new&arrive=2024"))).toMatchObject({
      phys: "2025",
      who: "all",
      arrive: 2024,
      names: { key: "year", arrival: "new" },
    });
  });
});
