/** Report 30 Summary logic. Every name, number and award here is invented. */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: { read: {} } }));

import type { OpenTrial } from "@/lib/edit/cancer-open-trials";
import {
  awardCore,
  buildSummary,
  departmentRows,
  federalKind,
  parseSummaryParams,
  qualifyingAwards,
  summaryScope,
  type AwardFileRow,
  type Person,
  type SummaryData,
} from "@/lib/edit/cancer-trials-summary";

describe("the federal rule", () => {
  it("finds the core NIH number, repairs Al for AI, ignores internal codes", () => {
    expect(awardCore("5R01CA123456-03")).toEqual({ mech: "R01", core: "R01CA123456" });
    expect(awardCore("1U01Al654321-01")).toEqual({ mech: "U01", core: "U01AI654321" });
    expect(awardCore("MSKCC 254279").mech).toBe("");
    expect(awardCore("VCUHS 242656").mech).toBe("");
    expect(awardCore("AY2 AX 000001").mech).toBe("");
  });
  it("sorts sponsors into NIH, other federal, through another institution, or not federal", () => {
    expect(federalKind("National Cancer Institute", "x")).toBe("nih");
    expect(federalKind("National Institutes of Health/NHLBI", "x")).toBe("nih");
    expect(federalKind("Department of Defense", "x")).toBe("other");
    expect(federalKind("Advanced Research Projects Agency for Health", "x")).toBe("other");
    expect(federalKind("Administration for Community Living", "x")).toBe("other");
    expect(federalKind("Some University", "5R01CA123456")).toBe("via");
    expect(federalKind("Some University", "W81XWH-20-1-0001")).toBe("via");
    expect(federalKind("Patient-Centered Outcomes Research Institute", "PCS-1")).toBeNull();
    expect(federalKind("A Foundation", "F-1")).toBeNull();
  });
});

const row = (o: Partial<AwardFileRow>): AwardFileRow => ({
  projectNumber: "5R01CA111111-02",
  cwid: "aaa1001",
  sponsor: "National Cancer Institute",
  start: "2024-01-01",
  end: "2027-06-30",
  pct: 50,
  pctSource: "human",
  title: "Lanterns in the dark",
  ...o,
});
const FAC = new Set(["aaa1001", "bbb2002"]);

describe("qualifying awards", () => {
  it("keeps active, above 0%, federal, non-training awards of current faculty, one row per award and leader", () => {
    const out = qualifyingAwards(
      [
        row({}),
        row({ projectNumber: "1R01CA111111-02S1" }), // same core, same leader: once
        row({ cwid: "bbb2002", pct: 100, pctSource: "llm" }), // same award, second leader
        row({ projectNumber: "T32CA222222", cwid: "bbb2002" }), // training
        row({ projectNumber: "R01CA333333", pct: 0 }),
        row({ projectNumber: "R01CA444444", end: "2026-01-01" }), // ended
        row({ projectNumber: "R01CA555555", cwid: "zzz9999" }), // not faculty
        row({ projectNumber: "F-1", sponsor: "A Foundation" }),
        row({ projectNumber: "", sponsor: "National Center for Advancing Translational Sciences" }), // hub part
      ],
      "2026-12-14",
      FAC,
    );
    expect(out.map((a) => [a.core, a.cwid, a.reviewed])).toEqual([
      ["R01CA111111", "aaa1001", true],
      ["R01CA111111", "bbb2002", false],
    ]);
  });
  it("leaves out NSF GRFP fellowships, but not other NSF or DoD awards", () => {
    const out = qualifyingAwards(
      [
        row({ projectNumber: "NSF 100001-01", sponsor: "National Science Foundation", title: "Pat Doe - Awarded NSF GRFP" }),
        row({ projectNumber: "NSF 100002-01", sponsor: "National Science Foundation", title: "Graduate Research Fellowship Program" }),
        row({ projectNumber: "NSF 100003-01", sponsor: "National Science Foundation", title: "CAREER: Fellowship of the rings" }),
        row({ projectNumber: "HT9425-24-1-0001", sponsor: "United States Department of Defense", title: "GRFP-like pathway in tumors" }),
      ],
      "2026-12-14",
      FAC,
    );
    expect(out.map((a) => a.core).sort()).toEqual(["HT9425-24-1-0001", "NSF 100003-01"]);
  });
  it("repairs a placeholder title from another row, and takes the latest end year", () => {
    const [a] = qualifyingAwards(
      [
        row({ title: "Subproject for Institution #3", end: "2027-01-01" }),
        row({ title: "The real title", start: "2020-01-01", end: "2029-01-01", pct: null }),
      ],
      "2026-12-14",
      FAC,
    );
    expect(a.title).toBe("The real title");
    expect(a.endYear).toBe("2029");
  });
});

const trial = (o: Partial<OpenTrial>): OpenTrial => ({
  protocolNumber: "P",
  nctId: null,
  title: "x",
  type: "Treatment",
  sponsorType: null,
  team: "Breast",
  dept: "Alchemy",
  div: null,
  pi: null,
  opened: "2022-01-01",
  target: null,
  total: 0,
  m12: 0,
  m6: 0,
  m1: 0,
  ...o,
});
const person = (cwid: string, deptName: string, divCode: string | null = null): Person => ({
  cwid,
  name: cwid.toUpperCase(),
  deptName,
  deptCode: deptName.slice(0, 3).toUpperCase(),
  divCode,
});
const faculty = [
  person("aaa1001", "Alchemy", "POT"),
  person("bbb2002", "Astronomy"),
  person("ccc3003", "Alchemy"),
];
const people = new Map(faculty.map((p) => [p.cwid, p]));
people.set("ddd4004", person("ddd4004", "Alchemy", "POT")); // left; last appointment in Alchemy
const DATA: SummaryData = {
  portfolio: {
    dataDate: "2026-10-14",
    trials: [
      trial({ protocolNumber: "1", opened: "2019-03-01", m12: 0, div: "Potions" }), // old, stalled
      trial({ protocolNumber: "2", opened: "2025-09-30", m12: 5, div: "Potions" }), // old, not stalled
      trial({ protocolNumber: "3", opened: "2026-02-01", m12: 3 }), // opened this year
      trial({ protocolNumber: "4", type: "Supportive Care", m12: 9 }),
      trial({ protocolNumber: "5", dept: "Astronomy", m12: 100 }),
    ],
  },
  accrual: {
    dataDate: "2026-11-30",
    rows: [
      { cwid: "aaa1001", name: null, year: 2023, subjects: 4 },
      { cwid: "ddd4004", name: null, year: 2023, subjects: 2 },
      { cwid: "bbb2002", name: null, year: 2024, subjects: 7 },
      { cwid: null, name: "Nobody, Known", year: 2024, subjects: 1 }, // unmatched: whole center only
      { cwid: null, name: null, year: 2024, subjects: 3 }, // no physician
      { cwid: "aaa1001", name: null, year: 2018, subjects: 50 }, // before 2019
    ],
  },
  awards: {
    cycle: "cycle-1",
    asOf: "2026-12-14",
    list: qualifyingAwards(
      [
        row({}),
        row({ cwid: "bbb2002", pct: 100 }),
        row({ projectNumber: "R01CA222222", sponsor: "Some University" }),
      ],
      "2026-12-14",
      FAC,
    ),
  },
  faculty,
  people,
};

describe("buildSummary", () => {
  it("whole center: every trial, every named physician, no-physician rows apart", () => {
    const v = buildSummary(DATA, summaryScope("center", "c", "Center", ""), true);
    expect(v.trials).toMatchObject({
      open: 5,
      tx: 4,
      other: 1,
      txM12: 108,
      otherM12: 9,
      old: 3,
      stall: 1,
      openedThisYear: 1,
    });
    expect(v.accrual?.find((y) => y.year === 2023)?.n).toBe(6);
    expect(v.accrual?.find((y) => y.year === 2024)?.n).toBe(8);
    expect(v.accrual?.map((y) => y.year)).toEqual([2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026]);
    expect(v.noPhysician).toBe(3);
    expect(v.awards).toMatchObject({ leaders: 2, awards: 2, nih: 1, via: 1, other: 0, partial: 2 });
    expect(v.faculty).toBe(3);
  });
  it("department: trials by the portfolio's department, people by their department, leavers included", () => {
    const v = buildSummary(DATA, summaryScope("department", "ALC", "Alchemy", ""), false);
    expect(v.trials).toMatchObject({ open: 4, tx: 3, txM12: 8 });
    expect(v.trials?.byDivision).toEqual([
      { div: "No division recorded", n: 2, tx: 1 },
      { div: "Potions", n: 2, tx: 2 },
    ]);
    expect(v.accrual?.find((y) => y.year === 2023)?.n).toBe(6);
    expect(v.accrual?.find((y) => y.year === 2024)?.n).toBe(0);
    expect(v.noPhysician).toBe(0);
    expect(v.awards).toMatchObject({ leaders: 1, awards: 2 });
    expect(v.faculty).toBe(2);
  });
  it("division: the portfolio's division, people by division code", () => {
    const v = buildSummary(DATA, summaryScope("division", "POT", "Potions", ""), false);
    expect(v.trials).toMatchObject({ open: 2, stall: 1 });
    expect(v.accrual?.find((y) => y.year === 2023)?.n).toBe(6);
    expect(v.faculty).toBe(1);
  });
  it("the department rows equal each department's own summary", () => {
    expect(departmentRows(DATA)).toEqual([
      {
        dept: "Alchemy",
        open: 4,
        tx: 3,
        other: 1,
        txM12: 8,
        otherM12: 9,
        faculty: 2,
        leaders: 1,
        awards: 2,
      },
      {
        dept: "Astronomy",
        open: 1,
        tx: 1,
        other: 0,
        txM12: 100,
        otherM12: 0,
        faculty: 1,
        leaders: 1,
        awards: 1,
      },
    ]);
  });
  it("parses only known award filters", () => {
    expect(parseSummaryParams(new URLSearchParams("subunit=Alchemy&award=via"))).toEqual({
      subunit: "Alchemy",
      award: "via",
    });
    expect(parseSummaryParams(new URLSearchParams("award=bogus")).award).toBeNull();
  });
});
