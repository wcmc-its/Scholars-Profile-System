/**
 * Report 30's pure half and its Openings loader: the params parser, one trial
 * per protocol number, the per-year and split counts, the list a count opens,
 * and whose trials each unit kind gets. Every person, trial and count here is
 * invented.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  centerRows: vi.fn(),
  queryRaw: vi.fn(),
  trialFindMany: vi.fn(),
  memberFindMany: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  db: { read: { $queryRaw: h.queryRaw, clinicalTrial: { findMany: h.trialFindMany }, centerMembership: { findMany: h.memberFindMany } }, write: {} },
}));
vi.mock("@/lib/center-collaboration/clinical-trials-report", () => ({
  loadClinicalTrialsReport: h.centerRows,
}));

import {
  CANCER_TRIALS_DEFAULT_VIEW,
  groupOpenings,
  loadTrialOpenings,
  openingsOpenValue,
  openingsSelectionLabel,
  parseCancerClinicalTrialsParams,
  selectOpenings,
  summarizeOpenings,
  type OpeningsLink,
} from "@/lib/edit/cancer-clinical-trials-report";

const parse = (qs: string) => parseCancerClinicalTrialsParams(new URLSearchParams(qs));

function link(over: Partial<OpeningsLink>): OpeningsLink {
  return {
    cwid: "aaa1001",
    name: "Ada Anders",
    protocolNumber: "P-1",
    nctNumber: "NCT00000001",
    title: "A study",
    phase: "PHASE2",
    principalSponsor: "Acme Pharma",
    sponsorClass: "industry",
    status: "OPEN TO ACCRUAL",
    firstOtaDate: new Date("2024-03-05T00:00:00Z"),
    ...over,
  };
}

const LINKS: OpeningsLink[] = [
  link({}),
  // The same trial under a second PI in the unit: one trial, two names.
  link({ cwid: "bbb2002", name: "Ben Brook" }),
  link({ protocolNumber: "P-2", title: "B study", phase: "PHASE1; PHASE2", sponsorClass: "nih", firstOtaDate: new Date("2022-11-30T00:00:00Z") }),
  link({ protocolNumber: "P-3", title: "C study", phase: null, sponsorClass: null, nctNumber: null, firstOtaDate: new Date("2024-12-31T00:00:00Z") }),
  link({ protocolNumber: "P-4", title: "D study", sponsorClass: "industry", firstOtaDate: null }),
];

describe("parseCancerClinicalTrialsParams", () => {
  it("opens on Summary; an unknown tab is the default", () => {
    expect(CANCER_TRIALS_DEFAULT_VIEW).toBe("summary");
    expect(parse("")).toEqual({ view: "summary", open: null });
    expect(parse("view=nonsense").view).toBe("summary");
    expect(parse("open=2024").open).toBeNull(); // `open` belongs to Openings only
    for (const v of ["summary", "accrual", "physicians", "open-trials", "openings"]) {
      expect(parse(`view=${v}`).view).toBe(v);
    }
  });

  it("reads which count's list is open, and round-trips it", () => {
    const cases = [
      { year: 2024, by: null, key: null },
      { year: "undated", by: null, key: null },
      { year: "all", by: "sponsor", key: "industry" },
      { year: 2023, by: "sponsor", key: "unknown" },
      { year: 2023, by: "phase", key: "1/2" },
      { year: 2023, by: "phase", key: "nr" },
    ] as const;
    for (const s of cases) {
      const sp = new URLSearchParams({ view: "openings", open: openingsOpenValue(s) });
      expect(parseCancerClinicalTrialsParams(sp).open).toEqual(s);
    }
  });

  it.each(["x", "24", "2024~sponsor", "2024~sponsor~nobody", "2024~phase~9", "2024~who~x", "2024~phase~2~x"])(
    "an open value it does not understand opens nothing: %s",
    (open) => {
      expect(parseCancerClinicalTrialsParams(new URLSearchParams({ open })).open).toBeNull();
    },
  );

  it("open belongs to Openings only", () => {
    expect(parse("view=summary&open=2024").open).toBeNull();
  });
});

describe("groupOpenings, summarizeOpenings, selectOpenings", () => {
  const trials = groupOpenings(LINKS);

  it("one trial per protocol number, newest opening first, undated last", () => {
    expect(trials.map((t) => [t.protocolNumber, t.opened, t.year])).toEqual([
      ["P-3", "2024-12-31", 2024],
      ["P-1", "2024-03-05", 2024],
      ["P-2", "2022-11-30", 2022],
      ["P-4", null, null],
    ]);
    expect(trials.find((t) => t.protocolNumber === "P-1")!.pis).toEqual([
      { cwid: "aaa1001", name: "Ada Anders" },
      { cwid: "bbb2002", name: "Ben Brook" },
    ]);
  });

  it("counts every year from first to last, empty years included, undated apart", () => {
    const s = summarizeOpenings(trials);
    expect(s.total).toBe(4);
    expect(s.years).toEqual([
      { year: 2022, count: 1 },
      { year: 2023, count: 0 },
      { year: 2024, count: 2 },
    ]);
    expect(s.undated).toBe(1);
  });

  it("splits by sponsor type and by phase, in the filter's order; totals include undated", () => {
    const s = summarizeOpenings(trials);
    expect(s.bySponsor).toEqual([
      { key: "industry", label: "Industry", byYear: { 2024: 1 }, total: 2 },
      { key: "nih", label: "NIH", byYear: { 2022: 1 }, total: 1 },
      { key: "unknown", label: "Unknown", byYear: { 2024: 1 }, total: 1 },
    ]);
    expect(s.byPhase).toEqual([
      { key: "1/2", label: "Phase 1/2", byYear: { 2022: 1 }, total: 1 },
      { key: "2", label: "Phase 2", byYear: { 2024: 1 }, total: 2 },
      { key: "nr", label: "Not reported", byYear: { 2024: 1 }, total: 1 },
    ]);
  });

  it("every count is the length of the list it opens", () => {
    const s = summarizeOpenings(trials);
    const n = (sel: Parameters<typeof selectOpenings>[1]) => selectOpenings(trials, sel).length;
    expect(n({ year: "all", by: null, key: null })).toBe(s.total);
    expect(n({ year: "undated", by: null, key: null })).toBe(s.undated);
    for (const y of s.years) expect(n({ year: y.year, by: null, key: null })).toBe(y.count);
    for (const [by, rows] of [["sponsor", s.bySponsor], ["phase", s.byPhase]] as const) {
      for (const r of rows) {
        expect(n({ year: "all", by, key: r.key })).toBe(r.total);
        for (const y of s.years) expect(n({ year: y.year, by, key: r.key })).toBe(r.byYear[y.year] ?? 0);
      }
    }
    expect(selectOpenings(trials, { year: 2024, by: "sponsor", key: "industry" }).map((t) => t.protocolNumber)).toEqual(["P-1"]);
  });

  it("names a selection", () => {
    expect(openingsSelectionLabel({ year: 2024, by: "sponsor", key: "industry" })).toBe("2024, Industry");
    expect(openingsSelectionLabel({ year: "all", by: "phase", key: "2" })).toBe("All years, Phase 2");
    expect(openingsSelectionLabel({ year: "undated", by: null, key: null })).toBe("No opening date on file");
  });

  it("no trials: no years, nothing to split", () => {
    expect(summarizeOpenings([])).toEqual({ total: 0, years: [], undated: 0, bySponsor: [], byPhase: [] });
  });
});

/** The raw query as text and values, whitespace folded. */
function lastQuery() {
  const [strings, ...values] = h.queryRaw.mock.calls.at(-1)!;
  const flat = (v: unknown): { sql: string; values: unknown[] } =>
    v !== null && typeof v === "object" && "strings" in v && "values" in v
      ? (v as unknown as { sql: string; values: unknown[] })
      : { sql: "?", values: [v] };
  const parts = values.map(flat);
  return {
    sql: (strings as string[]).reduce((acc, s, i) => acc + s + (parts[i]?.sql ?? ""), "").replace(/\s+/g, " "),
    values: parts.flatMap((p) => p.values),
  };
}

const RAW = {
  cwid: "aaa1001",
  preferred_name: "Ada Anders",
  protocol_number: "P-1",
  nct_number: null,
  title: "A study",
  phase: "PHASE3",
  principal_sponsor: null,
  sponsor_class: "wcm",
  status: "OPEN TO ACCRUAL",
  first_ota_date: new Date("2023-06-01T00:00:00Z"),
};

describe("loadTrialOpenings — whose trials", () => {
  beforeEach(() => vi.clearAllMocks());

  const MEMBER = { cwid: "aaa1001", startDate: null, endDate: null, membershipRoleKey: null };

  it("a department: PI links of active scholars in the department who are current cancer center members", async () => {
    h.queryRaw.mockResolvedValue([RAW, { ...RAW, cwid: "bbb2002", preferred_name: "Bo Berg", protocol_number: "P-2" }]);
    h.memberFindMany.mockResolvedValue([
      MEMBER,
      { ...MEMBER, cwid: "bbb2002", endDate: new Date("2020-01-01T00:00:00Z") }, // membership ended
    ]);
    const trials = await loadTrialOpenings("department", "D1");
    const q = lastQuery();
    expect(q.sql).toContain("FROM person_clinical_trial pct JOIN scholar s ON s.cwid = pct.cwid");
    expect(q.sql).toContain("s.deleted_at IS NULL AND s.status = 'active'");
    expect(q.sql).toContain("LOWER(pct.role) =");
    expect(q.sql).toContain("s.dept_code IN (");
    expect(q.sql).not.toContain("role_category");
    expect(q.values).toEqual(["principal investigator", "D1"]);
    expect(trials).toEqual([
      {
        protocolNumber: "P-1",
        nctNumber: null,
        title: "A study",
        sponsor: null,
        sponsorType: "wcm",
        phaseKey: "3",
        status: "OPEN TO ACCRUAL",
        opened: "2023-06-01",
        year: 2023,
        pis: [{ cwid: "aaa1001", name: "Ada Anders" }],
      },
    ]);
    expect(h.centerRows).not.toHaveBeenCalled();
    expect(h.memberFindMany.mock.calls[0][0].where).toEqual({
      centerCode: "meyer_cancer_center",
      cwid: { in: ["aaa1001", "bbb2002"] },
    });
  });

  it("a department whose PIs are not cancer center members: no trials", async () => {
    h.queryRaw.mockResolvedValue([RAW]);
    h.memberFindMany.mockResolvedValue([]);
    expect(await loadTrialOpenings("department", "D1")).toEqual([]);
  });

  it("a division: its directory members or, for a hand-kept one, its roster", async () => {
    h.queryRaw.mockResolvedValue([]);
    expect(await loadTrialOpenings("division", "V9")).toEqual([]);
    const q = lastQuery();
    expect(q.sql).toContain("s.div_code IN (");
    expect(q.sql).toContain("FROM division_membership");
    expect(q.sql).not.toContain("dept_code");
    expect(q.values).toEqual(["principal investigator", "V9", "V9"]);
  });

  it("a center: report 5's members, PI links only, with each trial's opening date", async () => {
    const row = {
      cwid: "ccc3003",
      personName: "Cy Cole",
      department: "Alchemy",
      role: "Principal Investigator",
      protocolNumber: "P-7",
      nctNumber: "NCT00000007",
      title: "G study",
      phase: "PHASE1",
      principalSponsor: "Acme Pharma",
      sponsorClass: "industry",
      status: "CLOSED TO ACCRUAL",
      isActive: false,
    };
    h.centerRows.mockResolvedValue([row, { ...row, protocolNumber: "P-8", role: "Investigator" }]);
    h.trialFindMany.mockResolvedValue([{ protocolNumber: "P-7", firstOtaDate: new Date("2021-02-03T00:00:00Z") }]);
    const trials = await loadTrialOpenings("center", "C1");
    expect(h.centerRows).toHaveBeenCalledWith(expect.anything(), "C1");
    expect(h.trialFindMany).toHaveBeenCalledWith({
      where: { protocolNumber: { in: ["P-7"] } },
      select: { protocolNumber: true, firstOtaDate: true },
    });
    expect(h.queryRaw).not.toHaveBeenCalled();
    expect(trials.map((t) => [t.protocolNumber, t.opened, t.pis])).toEqual([
      ["P-7", "2021-02-03", [{ cwid: "ccc3003", name: "Cy Cole" }]],
    ]);
  });

  it("a center with no members' trials, and a core, read nothing more", async () => {
    h.centerRows.mockResolvedValue([]);
    expect(await loadTrialOpenings("center", "C1")).toEqual([]);
    expect(await loadTrialOpenings("core", "K1")).toEqual([]);
    expect(h.trialFindMany).not.toHaveBeenCalled();
    expect(h.queryRaw).not.toHaveBeenCalled();
  });
});
