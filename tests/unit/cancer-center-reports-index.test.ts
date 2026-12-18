/**
 * `lib/edit/cancer-center-reports.ts` — `loadReportableUnitsForActor`,
 * `loadReportLiveness`, and `resolveNumberedReportCenterCode`, the queries
 * behind the Reports IA redesign's cross-unit index (2026-08-14) and the
 * org-unit publications reports plan's kind-widening (2026-08-16).
 * `resolveReportsCenterCode` has its own suite (`cancer-center-reports.test.ts`)
 * — this one is scoped to the multi-unit additions.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockLoadAllUnitsDirectory, mockLoadManageableUnits, mockRedirect } = vi.hoisted(() => ({
  mockLoadAllUnitsDirectory: vi.fn(),
  mockLoadManageableUnits: vi.fn(),
  mockRedirect: vi.fn((url: string) => {
    throw new Error(`__REDIRECT__:${url}`);
  }),
}));
vi.mock("@/lib/edit/manageable-units", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/edit/manageable-units")>();
  return { ...actual, loadAllUnitsDirectory: mockLoadAllUnitsDirectory, loadManageableUnits: mockLoadManageableUnits };
});
vi.mock("next/navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/navigation")>();
  return { ...actual, redirect: mockRedirect };
});

import {
  reportNumbersForUnit,
  loadReportLiveness,
  loadReportableUnitsForActor,
  resolveNumberedReportCenterCode,
  REPORT_CATALOG_SIZE,
  REPORT_NUMBERS_BY_KIND,
} from "@/lib/edit/cancer-center-reports";

beforeEach(() => {
  mockLoadAllUnitsDirectory.mockReset();
  mockLoadManageableUnits.mockReset();
  mockRedirect.mockClear();
  // Report 30 is flagged; on here, so the lists below are the full ones.
  vi.stubEnv("REPORT_CANCER_TRIALS", "on");
});
afterEach(() => vi.unstubAllEnvs());

function fakeDirectoryDb(opts: {
  programCodes?: string[];
  centerTypeRows?: Array<{ code: string; centerType: string }>;
  retiredCodes?: string[];
  /** Only needed by resolveNumberedReportCenterCode's `requested` branch,
   *  which falls through to the real (unmocked) loadAllUnitsForFinder. */
  allCenters?: Array<{ code: string; name: string }>;
} = {}) {
  return {
    department: { findMany: vi.fn().mockResolvedValue([]) },
    division: { findMany: vi.fn().mockResolvedValue([]) },
    center: { findMany: vi.fn().mockResolvedValue(opts.allCenters ?? opts.centerTypeRows ?? []) },
    centerProgram: {
      findMany: vi.fn().mockResolvedValue((opts.programCodes ?? []).map((centerCode) => ({ centerCode }))),
    },
    suppression: {
      findMany: vi.fn().mockResolvedValue((opts.retiredCodes ?? []).map((entityId) => ({ entityId }))),
    },
  };
}

describe("loadReportableUnitsForActor", () => {
  it("superuser: pulls every center org-wide (loadAllUnitsDirectory), filtered to a CenterProgram taxonomy", async () => {
    mockLoadAllUnitsDirectory.mockResolvedValue([
      { kind: "center", code: "meyer", name: "Meyer Cancer Center", centerType: "center" },
      { kind: "center", code: "epic", name: "Englander Institute", centerType: "institute" },
      { kind: "department", code: "d1", name: "Some Department", centerType: null },
    ]);
    const db = fakeDirectoryDb({ programCodes: ["meyer"] });
    const units = await loadReportableUnitsForActor(
      { cwid: "x", isSuperuser: true, isCommsSteward: false },
      db as never,
    );
    expect(units).toEqual([{ code: "meyer", kind: "center", name: "Meyer Cancer Center", centerType: "center" }]);
    expect(mockLoadManageableUnits).not.toHaveBeenCalled();
    // Regression: a superuser bypasses loadUnitEditContext's retired-unit
    // gate, so retired centers must not be filtered out at the source.
    expect(mockLoadAllUnitsDirectory).toHaveBeenCalledWith(expect.anything(), { includeRetired: true });
  });

  it("includeProgramless: a center without a program taxonomy is listed, marked hasPrograms false", async () => {
    mockLoadAllUnitsDirectory.mockResolvedValue([
      { kind: "center", code: "meyer", name: "Meyer Cancer Center", centerType: "center" },
      { kind: "center", code: "parker", name: "Parker Institute", centerType: "institute" },
    ]);
    const db = fakeDirectoryDb({ programCodes: ["meyer"] });
    const units = await loadReportableUnitsForActor(
      { cwid: "x", isSuperuser: true, isCommsSteward: false },
      db as never,
      ["center"],
      { includeProgramless: true },
    );
    expect(units).toEqual([
      { code: "meyer", kind: "center", name: "Meyer Cancer Center", centerType: "center" },
      { code: "parker", kind: "center", name: "Parker Institute", centerType: "institute", hasPrograms: false },
    ]);
  });

  it("reportNumbersForUnit: a program-less center gets only the general reports", () => {
    expect(reportNumbersForUnit("center", false)).toEqual([3, 4, 5, 6, 21, 29, 30]);
    expect(reportNumbersForUnit("center")).toEqual(REPORT_NUMBERS_BY_KIND.center);
    // hasPrograms only narrows centers.
    expect(reportNumbersForUnit("department", false)).toEqual(REPORT_NUMBERS_BY_KIND.department);
  });

  it("comms_steward takes the same global path as a superuser, but retired units stay excluded (they do NOT bypass the retired gate)", async () => {
    mockLoadAllUnitsDirectory.mockResolvedValue([
      { kind: "center", code: "meyer", name: "Meyer Cancer Center", centerType: "institute" },
    ]);
    const db = fakeDirectoryDb({ programCodes: ["meyer"] });
    const units = await loadReportableUnitsForActor(
      { cwid: "x", isSuperuser: false, isCommsSteward: true },
      db as never,
    );
    expect(units).toEqual([{ code: "meyer", kind: "center", name: "Meyer Cancer Center", centerType: "institute" }]);
    // loadUnitEditContext's retired gate excludes everyone but a superuser —
    // comms_steward must NOT get includeRetired even on the "global" path.
    expect(mockLoadAllUnitsDirectory).toHaveBeenCalledWith(expect.anything(), { includeRetired: false });
  });

  it("non-superuser: scoped to the actor's own grants, centerType enriched via a second query", async () => {
    mockLoadManageableUnits.mockResolvedValue({
      departments: [],
      divisions: [],
      centers: [
        { kind: "center", code: "meyer", name: "Meyer Cancer Center", role: "curator", href: "/edit/center/meyer" },
      ],
      total: 1,
    });
    const db = fakeDirectoryDb({
      programCodes: ["meyer"],
      centerTypeRows: [{ code: "meyer", centerType: "institute" }],
    });
    const units = await loadReportableUnitsForActor(
      { cwid: "curator1", isSuperuser: false, isCommsSteward: false },
      db as never,
    );
    expect(units).toEqual([{ code: "meyer", kind: "center", name: "Meyer Cancer Center", centerType: "institute" }]);
    expect(mockLoadAllUnitsDirectory).not.toHaveBeenCalled();
  });

  it("drops candidates without a CenterProgram taxonomy — the same data-driven gate resolveReportsCenterCode applies to one unit", async () => {
    mockLoadManageableUnits.mockResolvedValue({
      departments: [],
      divisions: [],
      centers: [{ kind: "center", code: "no_program", name: "No Program Center", role: "owner", href: "/x" }],
      total: 1,
    });
    const db = fakeDirectoryDb({ programCodes: [], centerTypeRows: [{ code: "no_program", centerType: "center" }] });
    const units = await loadReportableUnitsForActor(
      { cwid: "x", isSuperuser: false, isCommsSteward: false },
      db as never,
    );
    expect(units).toEqual([]);
  });

  it("excludes a retired unit for a non-superuser, non-comms_steward actor — loadManageableUnits carries no retirement filter of its own", async () => {
    mockLoadManageableUnits.mockResolvedValue({
      departments: [],
      divisions: [],
      centers: [
        { kind: "center", code: "meyer", name: "Meyer Cancer Center", role: "curator", href: "/edit/center/meyer" },
        { kind: "center", code: "retired_ctr", name: "Retired Center", role: "curator", href: "/edit/center/retired_ctr" },
      ],
      total: 2,
    });
    const db = fakeDirectoryDb({
      programCodes: ["meyer", "retired_ctr"],
      centerTypeRows: [
        { code: "meyer", centerType: "center" },
        { code: "retired_ctr", centerType: "center" },
      ],
      retiredCodes: ["retired_ctr"],
    });
    const units = await loadReportableUnitsForActor(
      { cwid: "curator1", isSuperuser: false, isCommsSteward: false },
      db as never,
    );
    expect(units).toEqual([{ code: "meyer", kind: "center", name: "Meyer Cancer Center", centerType: "center" }]);
  });

  it("returns [] with no further queries when the actor manages no centers at all", async () => {
    mockLoadManageableUnits.mockResolvedValue({ departments: [], divisions: [], centers: [], total: 0 });
    const db = fakeDirectoryDb();
    const units = await loadReportableUnitsForActor(
      { cwid: "x", isSuperuser: false, isCommsSteward: false },
      db as never,
    );
    expect(units).toEqual([]);
    expect(db.centerProgram.findMany).not.toHaveBeenCalled();
  });

  describe("allowedKinds widened to department/division", () => {
    it("global actor: department/division candidates pass through with no CenterProgram gate, centerType null", async () => {
      mockLoadAllUnitsDirectory.mockResolvedValue([
        { kind: "center", code: "meyer", name: "Meyer Cancer Center", centerType: "center" },
        { kind: "department", code: "surg", name: "Surgery", centerType: null },
        { kind: "division", code: "n001", name: "Cardiology (Medicine)", centerType: null },
        { kind: "core", code: "core1", name: "Some Core", centerType: null },
      ]);
      const db = fakeDirectoryDb({ programCodes: ["meyer"] });
      const units = await loadReportableUnitsForActor(
        { cwid: "x", isSuperuser: true, isCommsSteward: false },
        db as never,
        ["center", "department", "division"],
      );
      expect(units).toEqual([
        { code: "meyer", kind: "center", name: "Meyer Cancer Center", centerType: "center" },
        { code: "surg", kind: "department", name: "Surgery", centerType: null },
        { code: "n001", kind: "division", name: "Cardiology (Medicine)", centerType: null },
      ]);
    });

    it("non-superuser actor: pulls departments/divisions from loadManageableUnits, not just centers", async () => {
      mockLoadManageableUnits.mockResolvedValue({
        departments: [{ kind: "department", code: "surg", name: "Surgery", role: "curator", href: "/x" }],
        divisions: [{ kind: "division", code: "n001", name: "Cardiology (Medicine)", role: "owner", href: "/y" }],
        centers: [],
        total: 2,
      });
      const db = fakeDirectoryDb();
      const units = await loadReportableUnitsForActor(
        { cwid: "curator1", isSuperuser: false, isCommsSteward: false },
        db as never,
        ["center", "department", "division"],
      );
      expect(units).toEqual([
        { code: "surg", kind: "department", name: "Surgery", centerType: null },
        { code: "n001", kind: "division", name: "Cardiology (Medicine)", centerType: null },
      ]);
      // No center candidates at all — the CenterProgram taxonomy query never runs.
      expect(db.centerProgram.findMany).not.toHaveBeenCalled();
    });

    it("a retired department is still excluded for a non-superuser actor", async () => {
      mockLoadManageableUnits.mockResolvedValue({
        departments: [{ kind: "department", code: "surg", name: "Surgery", role: "curator", href: "/x" }],
        divisions: [],
        centers: [],
        total: 1,
      });
      const db = fakeDirectoryDb({ retiredCodes: ["surg"] });
      const units = await loadReportableUnitsForActor(
        { cwid: "curator1", isSuperuser: false, isCommsSteward: false },
        db as never,
        ["center", "department", "division"],
      );
      expect(units).toEqual([]);
    });
  });
});

function fakeLivenessDb(
  opts: {
    collab?: Array<{ centerCode: string; _count: { _all: number }; _max: { lastRefreshedAt: Date | null } }>;
    /** (centerCode, reportingCycle, cancerRelevantPercentSource) groups. */
    funding?: Array<{
      centerCode: string;
      reportingCycle: string;
      cancerRelevantPercentSource: string;
      _count: { _all: number };
      _max: { lastRefreshedAt: Date | null };
    }>;
    /** Centers to give exactly one active, visible member — backs
     *  `countActiveCenterMembersByCode`'s real query shape rather than
     *  re-deriving its own groupBy (loadReportLiveness reuses that helper). */
    activeMemberCenterCodes?: string[];
    /** deptCode/divCode groupBy rows for the department/division proxy. */
    deptGroups?: Array<{ deptCode: string; _count: { _all: number } }>;
    divGroups?: Array<{ divCode: string; _count: { _all: number } }>;
  } = {},
) {
  const codes = opts.activeMemberCenterCodes ?? [];
  return {
    centerCollabCandidate: { groupBy: vi.fn().mockResolvedValue(opts.collab ?? []) },
    cancerCenterFundingAward: { groupBy: vi.fn().mockResolvedValue(opts.funding ?? []) },
    centerMembership: {
      findMany: vi
        .fn()
        .mockResolvedValue(
          codes.map((centerCode, i) => ({ centerCode, cwid: `member${i}`, startDate: null, endDate: null })),
        ),
    },
    scholar: {
      findMany: vi.fn().mockResolvedValue(codes.map((_, i) => ({ cwid: `member${i}` }))),
      groupBy: vi.fn((args: { by: string[] }) =>
        Promise.resolve(args.by[0] === "deptCode" ? (opts.deptGroups ?? []) : (opts.divGroups ?? [])),
      ),
    },
  };
}

function fundingGroup(
  centerCode: string,
  reportingCycle: string,
  cancerRelevantPercentSource: string,
  count: number,
  lastRefreshedAt: Date | null,
) {
  return { centerCode, reportingCycle, cancerRelevantPercentSource, _count: { _all: count }, _max: { lastRefreshedAt } };
}

describe("loadReportLiveness", () => {
  it("returns an empty map with no queries for an empty unit list", async () => {
    const db = fakeLivenessDb();
    const result = await loadReportLiveness([], db as never);
    expect(result.size).toBe(0);
    expect(db.centerCollabCandidate.groupBy).not.toHaveBeenCalled();
  });

  it("reports 1 & 2 live from real row counts; reports 3-6 proxied by active-membership existence (center)", async () => {
    const d1 = new Date("2026-08-11T00:00:00Z");
    const db = fakeLivenessDb({
      collab: [{ centerCode: "meyer", _count: { _all: 3 }, _max: { lastRefreshedAt: d1 } }],
      activeMemberCenterCodes: ["meyer"],
    });
    const result = await loadReportLiveness([{ code: "meyer", kind: "center" }], db as never);
    const meyer = result.get("meyer");
    expect(meyer?.liveCount).toBe(12); // 1, 3, 4, 5, 6, 17, 18, 19, 20, 21, 29, 30 — not 2 (zero funding rows)
    expect(meyer?.totalCount).toBe(REPORT_CATALOG_SIZE);
    expect(meyer?.lastRefreshedAt).toEqual(d1);
    expect(meyer?.perReport).toEqual([
      { n: 1, live: true, lastRefreshedAt: d1 },
      { n: 2, live: false, lastRefreshedAt: null, reportingCycle: null, toReview: 0 },
      { n: 3, live: true, lastRefreshedAt: null },
      { n: 4, live: true, lastRefreshedAt: null },
      { n: 5, live: true, lastRefreshedAt: null },
      { n: 6, live: true, lastRefreshedAt: null },
      { n: 17, live: true, lastRefreshedAt: null },
      { n: 18, live: true, lastRefreshedAt: null },
      { n: 19, live: true, lastRefreshedAt: null },
      { n: 20, live: true, lastRefreshedAt: null },
      { n: 21, live: true, lastRefreshedAt: null },
      { n: 29, live: true, lastRefreshedAt: null },
      { n: 30, live: true, lastRefreshedAt: null },
    ]);
  });

  it("a center with zero rows anywhere still gets a full all-false entry, not a missing map key", async () => {
    const db = fakeLivenessDb();
    const result = await loadReportLiveness([{ code: "empty_center", kind: "center" }], db as never);
    expect(result.get("empty_center")).toEqual({
      perReport: [
        { n: 1, live: false, lastRefreshedAt: null },
        { n: 2, live: false, lastRefreshedAt: null, reportingCycle: null, toReview: 0 },
        { n: 3, live: false, lastRefreshedAt: null },
        { n: 4, live: false, lastRefreshedAt: null },
        { n: 5, live: false, lastRefreshedAt: null },
        { n: 6, live: false, lastRefreshedAt: null },
        { n: 17, live: false, lastRefreshedAt: null },
        { n: 18, live: false, lastRefreshedAt: null },
        { n: 19, live: false, lastRefreshedAt: null },
        { n: 20, live: false, lastRefreshedAt: null },
        { n: 21, live: false, lastRefreshedAt: null },
        { n: 29, live: false, lastRefreshedAt: null },
        { n: 30, live: false, lastRefreshedAt: null },
      ],
      liveCount: 0,
      totalCount: REPORT_CATALOG_SIZE,
      lastRefreshedAt: null,
    });
  });

  it("the aggregate lastRefreshedAt is the max across reports 1 and 2, not just report 1's", async () => {
    const older = new Date("2026-08-01T00:00:00Z");
    const newer = new Date("2026-08-12T00:00:00Z");
    const db = fakeLivenessDb({
      collab: [{ centerCode: "c1", _count: { _all: 1 }, _max: { lastRefreshedAt: older } }],
      funding: [fundingGroup("c1", "osra-2026-07-14", "llm", 1, newer)],
    });
    const result = await loadReportLiveness([{ code: "c1", kind: "center" }], db as never);
    expect(result.get("c1")?.lastRefreshedAt).toEqual(newer);
  });

  it("report 2 carries the LATEST cycle and that cycle's rows no human has reviewed yet", async () => {
    const d = (s: string) => new Date(`${s}T00:00:00Z`);
    const db = fakeLivenessDb({
      // In the order the database returns them (`reportingCycle desc`).
      funding: [
        fundingGroup("meyer", "osra-2026-07-14", "llm", 50, d("2026-07-14")),
        fundingGroup("meyer", "osra-2026-07-14", "human", 30, d("2026-07-20")),
        // Any source other than 'human' or 'rule' is still awaiting review.
        fundingGroup("meyer", "osra-2026-07-14", "import", 8, d("2026-07-14")),
        // MCC's rule decided these outright: nothing to review.
        fundingGroup("meyer", "osra-2026-07-14", "rule", 20, d("2026-07-14")),
        // An older cycle's unreviewed rows never count toward today's review.
        fundingGroup("meyer", "osra-2026-01-10", "llm", 40, d("2026-01-10")),
      ],
    });
    const result = await loadReportLiveness([{ code: "meyer", kind: "center" }], db as never);
    expect(result.get("meyer")?.perReport[1]).toEqual({
      n: 2,
      live: true,
      lastRefreshedAt: d("2026-07-20"),
      reportingCycle: "osra-2026-07-14",
      toReview: 58,
    });
    // One grouping serves all three signals.
    expect(db.cancerCenterFundingAward.groupBy).toHaveBeenCalledTimes(1);
    expect(db.cancerCenterFundingAward.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({ by: ["centerCode", "reportingCycle", "cancerRelevantPercentSource"] }),
    );
  });

  it("the latest cycle is the one whose name carries the latest date, as the NCI 2A loader resolves it", async () => {
    // As strings (and under MySQL's collation) "osra-…" sorts after "infoed-…";
    // the index would then label and count a cycle the report doesn't open on.
    const db = fakeLivenessDb({
      funding: [
        fundingGroup("meyer", "osra-2026-07-14", "llm", 5, null),
        fundingGroup("meyer", "infoed-2026-12-05", "llm", 9, null),
      ],
    });
    const result = await loadReportLiveness([{ code: "meyer", kind: "center" }], db as never);
    expect(result.get("meyer")?.perReport[1]).toMatchObject({ reportingCycle: "infoed-2026-12-05", toReview: 9 });
  });

  it("a fully reviewed latest cycle reports toReview 0", async () => {
    const db = fakeLivenessDb({
      funding: [fundingGroup("meyer", "osra-2026-07-14", "human", 12, new Date("2026-07-14T00:00:00Z"))],
    });
    const result = await loadReportLiveness([{ code: "meyer", kind: "center" }], db as never);
    expect(result.get("meyer")?.perReport[1]).toMatchObject({ live: true, toReview: 0 });
  });

  it("a department only carries reports 3 & 6 — no reports 1/2/4/5 entries at all", async () => {
    const db = fakeLivenessDb({ deptGroups: [{ deptCode: "surg", _count: { _all: 4 } }] });
    const result = await loadReportLiveness([{ code: "surg", kind: "department" }], db as never);
    expect(result.get("surg")).toEqual({
      perReport: [
        { n: 3, live: true, lastRefreshedAt: null },
        { n: 6, live: true, lastRefreshedAt: null },
        { n: 29, live: true, lastRefreshedAt: null },
        { n: 30, live: true, lastRefreshedAt: null },
      ],
      liveCount: 4,
      totalCount: REPORT_NUMBERS_BY_KIND.department.length,
      lastRefreshedAt: null,
    });
    // Center-only groupBys never run when there's no center in the batch.
    expect(db.centerCollabCandidate.groupBy).not.toHaveBeenCalled();
  });

  it("a division with zero active members reports both 3 & 6 as not-live", async () => {
    const db = fakeLivenessDb({ divGroups: [] });
    const result = await loadReportLiveness([{ code: "n001", kind: "division" }], db as never);
    expect(result.get("n001")?.perReport).toEqual([
      { n: 3, live: false, lastRefreshedAt: null },
      { n: 6, live: false, lastRefreshedAt: null },
      { n: 29, live: false, lastRefreshedAt: null },
      { n: 30, live: false, lastRefreshedAt: null },
    ]);
    expect(result.get("n001")?.totalCount).toBe(4);
  });

  it("mixes center and department units in one batched call, each getting its own catalog size", async () => {
    const db = fakeLivenessDb({
      activeMemberCenterCodes: ["meyer"],
      deptGroups: [{ deptCode: "surg", _count: { _all: 1 } }],
    });
    const result = await loadReportLiveness(
      [
        { code: "meyer", kind: "center" },
        { code: "surg", kind: "department" },
      ],
      db as never,
    );
    expect(result.get("meyer")?.totalCount).toBe(13);
    expect(result.get("surg")?.totalCount).toBe(4);
  });

  it("REPORT_CANCER_TRIALS off: report 30 is in no unit's list or counts", async () => {
    vi.stubEnv("REPORT_CANCER_TRIALS", "off");
    expect(reportNumbersForUnit("center")).toEqual([1, 2, 3, 4, 5, 6, 17, 18, 19, 20, 21, 29]);
    expect(reportNumbersForUnit("center", false)).toEqual([3, 4, 5, 6, 21, 29]);
    expect(reportNumbersForUnit("department")).toEqual([3, 6, 29]);
    expect(reportNumbersForUnit("division")).toEqual([3, 6, 29]);
    const db = fakeLivenessDb({ deptGroups: [{ deptCode: "surg", _count: { _all: 1 } }] });
    const surg = (await loadReportLiveness([{ code: "surg", kind: "department" }], db as never)).get("surg");
    expect(surg?.perReport.map((r) => r.n)).toEqual([3, 6, 29]);
    expect(surg?.totalCount).toBe(3);
  });
});

describe("resolveNumberedReportCenterCode", () => {
  it("an explicit ?center= resolves the same way resolveReportsCenterCode always has (org-wide, not actor-scoped)", async () => {
    const db = fakeDirectoryDb({
      allCenters: [{ code: "meyer", name: "Meyer Cancer Center" }],
      programCodes: ["meyer"],
    });
    const unit = await resolveNumberedReportCenterCode(
      { cwid: "x", isSuperuser: false, isCommsSteward: false },
      db as never,
      "meyer",
    );
    expect(unit).toEqual({ code: "meyer", kind: "center" });
    expect(mockLoadManageableUnits).not.toHaveBeenCalled();
  });

  it("no ?center=, exactly one reportable unit: resolves straight to it — today's existing behavior, unchanged", async () => {
    mockLoadManageableUnits.mockResolvedValue({
      departments: [],
      divisions: [],
      centers: [{ kind: "center", code: "meyer", name: "Meyer Cancer Center", role: "curator", href: "/x" }],
      total: 1,
    });
    const db = fakeDirectoryDb({ programCodes: ["meyer"], centerTypeRows: [{ code: "meyer", centerType: "center" }] });
    const unit = await resolveNumberedReportCenterCode(
      { cwid: "curator1", isSuperuser: false, isCommsSteward: false },
      db as never,
      undefined,
    );
    expect(unit).toEqual({ code: "meyer", kind: "center" });
  });

  it("no ?center=, zero reportable units: redirects to the index instead of resolveReportsCenterCode's org-wide default-pick", async () => {
    mockLoadManageableUnits.mockResolvedValue({ departments: [], divisions: [], centers: [], total: 0 });
    const db = fakeDirectoryDb();
    await expect(
      resolveNumberedReportCenterCode(
        { cwid: "x", isSuperuser: false, isCommsSteward: false },
        db as never,
        undefined,
      ),
    ).rejects.toThrow("__REDIRECT__:/edit/reports");
  });

  it("no ?center=, more than one reportable unit: redirects to the index — no picker of its own to fall back on", async () => {
    mockLoadManageableUnits.mockResolvedValue({
      departments: [],
      divisions: [],
      centers: [
        { kind: "center", code: "meyer", name: "Meyer Cancer Center", role: "curator", href: "/x" },
        { kind: "center", code: "epic", name: "Englander Institute", role: "curator", href: "/y" },
      ],
      total: 2,
    });
    const db = fakeDirectoryDb({
      programCodes: ["meyer", "epic"],
      centerTypeRows: [
        { code: "meyer", centerType: "center" },
        { code: "epic", centerType: "institute" },
      ],
    });
    await expect(
      resolveNumberedReportCenterCode(
        { cwid: "curator1", isSuperuser: false, isCommsSteward: false },
        db as never,
        undefined,
      ),
    ).rejects.toThrow("__REDIRECT__:/edit/reports");
  });

  describe("widened allowedKinds (reports 3/6)", () => {
    it("an explicit ?center=<deptCode>&kind=department skips resolveReportsCenterCode's taxonomy gate entirely", async () => {
      const db = fakeDirectoryDb();
      const unit = await resolveNumberedReportCenterCode(
        { cwid: "x", isSuperuser: false, isCommsSteward: false },
        db as never,
        "surg",
        { allowedKinds: ["center", "department", "division"], requestedKind: "department" },
      );
      expect(unit).toEqual({ code: "surg", kind: "department" });
      // Never touched the center-only taxonomy resolver.
      expect(db.centerProgram.findMany).not.toHaveBeenCalled();
    });

    it("no ?center=, exactly one reportable unit which is a department: resolves to it with kind carried through", async () => {
      mockLoadManageableUnits.mockResolvedValue({
        departments: [{ kind: "department", code: "surg", name: "Surgery", role: "curator", href: "/x" }],
        divisions: [],
        centers: [],
        total: 1,
      });
      const db = fakeDirectoryDb();
      const unit = await resolveNumberedReportCenterCode(
        { cwid: "curator1", isSuperuser: false, isCommsSteward: false },
        db as never,
        undefined,
        { allowedKinds: ["center", "department", "division"] },
      );
      expect(unit).toEqual({ code: "surg", kind: "department" });
    });
  });
});
