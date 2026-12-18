import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";

import {
  day,
  parseAccrualFile,
  parseAccrualLoad,
  parseNames,
  parsePortfolio,
  readSheets,
  type Sheet,
} from "@/etl/cancer-trials/parse";

// Synthetic fixtures only: invented people, CWIDs, protocols and counts.
const names = parseNames(
  JSON.stringify([
    ["Doe, Jane", "jad9001"],
    ["Roe, Richard", "rir9002"],
    ["Roe, Rich", "rir9002"],
  ]),
);

const FILTERS = [
  "Protocol Type is Treatment",
  "Campus CC is A, B, or C",
  "Abandoned Status CC is not YES",
];
const footer = (team?: string) =>
  ["Applied filters:", ...(team ? [`Subject Oncology Group is ${team}`] : []), ...FILTERS].join("\n");

function accrualSheet(team?: string): Sheet {
  return {
    name: "Export",
    rows: [
      ["Calendar Date Year", "2018", 2019, "2020", "2019-2020", "Total"],
      ...(team ? [["Treating Physician", "MRN Concat Count ALL", "MRN Concat Count ALL"]] : []),
      ["Doe, Jane", null, 3, 4, 7, 7],
      ["Roe, Richard", 1, 2, null, 2, 3],
      ["Roe, Rich", null, 1, null, 1, 1],
      ["Poe, Edgar", null, null, 5, 5, 5],
      ["Nobody, Zero", null, null, null, 0, 0],
      ["#", null, 2, null, 2, 2],
      [null],
      [footer(team)],
    ],
  };
}

describe("parseNames", () => {
  it("accepts pairs or an object, keyed case- and space-insensitively", () => {
    expect(parseNames('{"Doe,  Jane ": "jad9001"}').get("doe, jane")).toBe("jad9001");
  });
  it("refuses a bad CWID and a name mapped twice", () => {
    expect(() => parseNames('[["Doe, Jane", "Not A Cwid"]]')).toThrow(/bad entry/);
    expect(() => parseNames('[["Doe, Jane", "jad9001"], ["doe, jane", "jad9002"]]')).toThrow(/two CWIDs/);
  });
});

describe("day", () => {
  it("reads MM/DD/YYYY text and date cells as UTC midnight", () => {
    expect(day("06/18/2026")?.toISOString()).toBe("2026-06-18T00:00:00.000Z");
    expect(day(new Date("2026-06-18T00:00:00Z"))?.toISOString()).toBe("2026-06-18T00:00:00.000Z");
    expect(day("02/30/2026")).toBeNull();
    expect(day("NA")).toBeNull();
  });
});

describe("parseAccrualFile", () => {
  it("reads year columns only, sums spellings of one CWID, keeps '#' and unmatched names", () => {
    const res = parseAccrualFile(accrualSheet(), names);
    expect(res.team).toBeNull();
    expect(res.filters).toBe(FILTERS.join("\n"));
    expect(res.unmatched).toEqual(["Poe, Edgar"]);
    const get = (who: string | null, year: number) =>
      res.rows.find((r) => (r.physicianCwid ?? r.physicianName) === who && r.year === year)?.subjects;
    expect(get("jad9001", 2019)).toBe(3);
    expect(get("jad9001", 2020)).toBe(4);
    expect(get("rir9002", 2018)).toBe(1);
    expect(get("rir9002", 2019)).toBe(3);
    expect(get("Poe, Edgar", 2020)).toBe(5);
    expect(get(null, 2019)).toBe(2); // the "#" row: no physician recorded
    // Range and Total columns never become a year.
    expect(res.rows.every((r) => r.year >= 2018 && r.year <= 2020)).toBe(true);
    expect(res.rows.reduce((s, r) => s + r.subjects, 0)).toBe(18);
  });

  it("takes the team from the footer and skips the sub-header row", () => {
    const res = parseAccrualFile(accrualSheet("BREAST"), names);
    expect(res.team).toBe("BREAST");
    expect(res.filters).toBe(FILTERS.join("\n"));
    expect(res.rows.every((r) => r.subjectDiseaseTeam === "BREAST")).toBe(true);
  });

  it("refuses a count that is not a whole number, a row that is not a name, and a wrong Total", () => {
    const bad = (edit: (rows: unknown[][]) => void) => {
      const sh = accrualSheet();
      edit(sh.rows);
      return () => parseAccrualFile(sh, names);
    };
    expect(bad((rows) => (rows[1][2] = "N/A"))).toThrow(/not a whole number/);
    expect(bad((rows) => (rows[1][0] = "Unknown"))).toThrow(/not "Surname, Given"/);
    expect(bad((rows) => (rows[1][5] = 8))).toThrow(/Total says 8/);
  });

  it("refuses a sheet with no footer", () => {
    expect(() => parseAccrualFile({ name: "x", rows: [["Year", "2019"], ["Doe, Jane", 1]] }, names)).toThrow(
      /Applied filters/,
    );
  });
});

describe("parseAccrualLoad", () => {
  it("refuses mixed kinds, a repeated team and disagreeing filters", () => {
    expect(() => parseAccrualLoad("physician_accrual", [accrualSheet("GU")], names)).toThrow();
    expect(() => parseAccrualLoad("team_accrual", [accrualSheet()], names)).toThrow(/no Subject/);
    expect(() => parseAccrualLoad("team_accrual", [accrualSheet("GU"), accrualSheet("GU")], names)).toThrow(
      /two files for team GU/,
    );
    const other = accrualSheet("BMT");
    other.rows[other.rows.length - 1] = [footer("BMT").replace("not YES", "YES")];
    expect(() => parseAccrualLoad("team_accrual", [accrualSheet("GU"), other], names)).toThrow(/disagree/);
  });

  it("stacks team files", () => {
    const res = parseAccrualLoad("team_accrual", [accrualSheet("GU"), accrualSheet("BMT")], names);
    expect(res.teams).toEqual(["GU", "BMT"]);
    expect(res.rows.reduce((s, r) => s + r.subjects, 0)).toBe(36);
  });
});

const PORTFOLIO_HEADER = [
  "Protocol Number",
  "PI Name",
  "Primary DMT",
  "Department",
  "Title",
  "Short Title",
  "Protocol Type",
  "DT4 Report Type",
  "Principal Sponsor",
  "DT4 Sponsor Type Override",
  "Network Group",
  "Management Group",
  "NCT Number",
  "First Open To Accrual Date",
  "WCM/NYP",
  "Brooklyn MH",
  "NYP-Queens",
  "Overall Protocol Status",
  "Current Status Date ",
  "Target Accrual",
  "RC Total Accrual Goal (Lower)",
  "|",
  "12 Month Accrual",
  "6 Month Accrual",
  "1 Month Accrual",
  "Overall Total Accruals",
];
const protocol = (pn: string, pi: string) => [
  pn,
  pi,
  "GU",
  "Medicine-Example",
  "A trial of something",
  0,
  "Treatment",
  "Interventional",
  "Example Pharma",
  "Industry",
  0,
  "GROUP X",
  "NA",
  "06/18/2026",
  "OPEN TO ACCRUAL",
  "#",
  "OPEN TO ACCRUAL",
  "OPEN TO ACCRUAL",
  new Date("2026-06-20T00:00:00Z"),
  100,
  80,
  "|",
  12,
  6,
  1,
  40,
];

async function portfolioWorkbook(): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet("Cover").addRow(["Active portfolio"]);
  const gu = wb.addWorksheet("GU");
  gu.addRow(PORTFOLIO_HEADER);
  gu.addRow(protocol("99-0000001", "Doe, Jane"));
  gu.addRow([]);
  gu.addRow(protocol("99-0000002", "Unknown, Person"));
  const bmt = wb.addWorksheet("BMT");
  bmt.addRow(["Some title line"]);
  bmt.addRow(PORTFOLIO_HEADER);
  bmt.addRow(protocol("99-0000001", "Doe, Jane"));
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}

describe("parsePortfolio", () => {
  it("stacks sheets, maps every column, reads blanks as null and keeps the first of a repeat", async () => {
    const res = parsePortfolio(await readSheets(await portfolioWorkbook()), names);
    expect(res.skippedSheets).toEqual(["Cover"]);
    expect(res.duplicates).toEqual(["99-0000001"]);
    expect(res.unmatchedPis).toEqual(["Unknown, Person"]);
    expect(res.protocols.map((p) => p.protocolNumber)).toEqual(["99-0000001", "99-0000002"]);
    expect(res.protocols[0]).toEqual({
      protocolNumber: "99-0000001",
      nctId: null,
      title: "A trial of something",
      shortTitle: null,
      protocolType: "Treatment",
      dt4ReportType: "Interventional",
      primaryDiseaseTeam: "GU",
      department: "Medicine-Example",
      piName: "Doe, Jane",
      piCwid: "jad9001",
      sponsor: "Example Pharma",
      dt4SponsorType: "Industry",
      networkGroup: null,
      status: "OPEN TO ACCRUAL",
      statusDate: new Date("2026-06-20T00:00:00Z"),
      statusWcm: "OPEN TO ACCRUAL",
      statusBrooklyn: null,
      statusQueens: "OPEN TO ACCRUAL",
      firstOpenDate: new Date("2026-06-18T00:00:00Z"),
      targetAccrual: 100,
      accrualGoalLower: 80,
      accrual12m: 12,
      accrual6m: 6,
      accrual1m: 1,
      accrualTotal: 40,
    });
    expect(res.protocols[1].piCwid).toBeNull();
  });

  it("refuses a date or count cell that does not parse", () => {
    const withCell = (i: number, v: unknown) => {
      const r: unknown[] = protocol("99-1", "Doe, Jane");
      r[i] = v;
      return () => parsePortfolio([{ name: "GU", rows: [PORTFOLIO_HEADER, r] }], names);
    };
    expect(withCell(PORTFOLIO_HEADER.indexOf("First Open To Accrual Date"), "2026-06-18")).toThrow(/not a date/);
    expect(withCell(PORTFOLIO_HEADER.indexOf("Target Accrual"), 12.5)).toThrow(/whole number/);
  });

  it("refuses a sheet missing a column", () => {
    const rows = [PORTFOLIO_HEADER.filter((h) => h !== "Target Accrual"), protocol("99-1", "Doe, Jane")];
    expect(() => parsePortfolio([{ name: "GU", rows }], names)).toThrow(/Target Accrual/);
  });
});
