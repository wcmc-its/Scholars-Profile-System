/**
 * NCI Table 2A center routes:
 *   GET   /api/edit/center/[code]/nci-2a           — list a cycle's rows
 *   PATCH /api/edit/center/[code]/nci-2a/[awardId]  — reviewer override
 *
 *  - GET: 401 unauthenticated, 404 unknown slug, 403 non-curator; no `cycle`
 *    resolves the latest by `reportingCycle desc`; shapes nested allocations +
 *    computes the derived $ columns (Cancer-Relevant Annual Project DC,
 *    Annual Program Direct Costs).
 *  - PATCH: 400 on an out-of-range percent, allocations not summing to 100, or
 *    an invented program code (never trusted, mirrors the Bedrock module's own
 *    gate); 404 on an award outside this center; 403 non-curator; a successful
 *    percent-only or allocations-only override sets `source: "human"` on
 *    exactly the touched field and writes one audit row
 *    (`cancer_funding_override`).
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  mockGetEditSession,
  mockTransaction,
  mockExecuteRaw,
  mockCenterFindUnique,
  mockUnitAdminFindMany,
  mockCenterProgramFindMany,
  mockAwardFindMany,
  mockAwardFindFirst,
  mockAwardFindUnique,
  mockTxAwardUpdate,
  mockGrantFindMany,
  mockMembershipFindMany,
} = vi.hoisted(() => ({
  mockGetEditSession: vi.fn(),
  mockTransaction: vi.fn(),
  mockExecuteRaw: vi.fn(),
  mockCenterFindUnique: vi.fn(),
  mockUnitAdminFindMany: vi.fn(),
  mockCenterProgramFindMany: vi.fn(),
  mockAwardFindMany: vi.fn(),
  mockAwardFindFirst: vi.fn(),
  mockAwardFindUnique: vi.fn(),
  mockTxAwardUpdate: vi.fn(),
  mockGrantFindMany: vi.fn(),
  mockMembershipFindMany: vi.fn(),
}));

vi.mock("@/lib/auth/superuser", () => ({ getEditSession: mockGetEditSession }));
vi.mock("@/lib/auth/effective-identity", () => ({
  getEffectiveEditSession: mockGetEditSession,
  impersonationActive: vi.fn().mockReturnValue(false),
}));
vi.mock("@/lib/auth/session-server", () => ({
  getSession: vi.fn(async () => {
    const s = await mockGetEditSession();
    return s ? { cwid: s.cwid, iat: 0, exp: 0 } : null;
  }),
}));
vi.mock("@/lib/db", () => ({
  db: {
    read: {
      center: { findUnique: mockCenterFindUnique },
      unitAdmin: { findMany: mockUnitAdminFindMany },
      centerProgram: { findMany: mockCenterProgramFindMany },
      cancerCenterFundingAward: {
        findMany: mockAwardFindMany,
        findFirst: mockAwardFindFirst,
        findUnique: mockAwardFindUnique,
      },
      grant: { findMany: mockGrantFindMany },
      centerMembership: { findMany: mockMembershipFindMany },
      // The PI disease-area lookup (loadNci2aReport); none published here.
      cancerCenterDiseaseAssignment: { findMany: async () => [] },
      cancerCenterDiseaseDecision: { findMany: async () => [] },
    },
    write: { $transaction: mockTransaction },
  },
}));

import { GET } from "@/app/api/edit/center/[code]/nci-2a/route";
import { PATCH } from "@/app/api/edit/center/[code]/nci-2a/[awardId]/route";

const CURATOR = { cwid: "cur001", isSuperuser: false };
const NONADMIN = { cwid: "non001", isSuperuser: false };
const CENTER = { code: "meyer_cancer_center", slug: "meyer-cancer-center" };
const PROGRAMS = [
  { code: "CB", label: "Cancer Biology" },
  { code: "CGE", label: "Cancer Genetics & Epigenetics" },
];

const fakeTx = {
  cancerCenterFundingAward: { update: mockTxAwardUpdate },
  $executeRaw: mockExecuteRaw,
};

function get(url: string): NextRequest {
  return new NextRequest(url, { headers: { "sec-fetch-site": "same-origin" } });
}
function patch(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/edit/center/meyer-cancer-center/nci-2a/award-1", {
    method: "PATCH",
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockGetEditSession.mockResolvedValue(CURATOR);
  mockCenterFindUnique.mockResolvedValue(CENTER);
  mockUnitAdminFindMany.mockResolvedValue([{ entityType: "center", entityId: CENTER.code, role: "curator" }]);
  mockCenterProgramFindMany.mockResolvedValue(PROGRAMS);
  mockGrantFindMany.mockResolvedValue([]);
  mockMembershipFindMany.mockResolvedValue([]);
  mockTransaction.mockImplementation(async (cb: (tx: typeof fakeTx) => unknown) => cb(fakeTx));
  mockExecuteRaw.mockResolvedValue(1);
  mockTxAwardUpdate.mockResolvedValue({ id: "award-1" });
});

describe("GET /api/edit/center/[code]/nci-2a", () => {
  it("401s when unauthenticated", async () => {
    mockGetEditSession.mockResolvedValue(null);
    const res = await GET(get("http://localhost/x?cycle=osra-2026-07-14"), {
      params: Promise.resolve({ code: "meyer_cancer_center" }),
    });
    expect(res.status).toBe(401);
  });

  it("404s on an unknown center slug", async () => {
    mockCenterFindUnique.mockResolvedValue(null);
    const res = await GET(get("http://localhost/x"), { params: Promise.resolve({ code: "nope" }) });
    expect(res.status).toBe(404);
  });

  it("403s a non-curator, non-superuser caller", async () => {
    mockGetEditSession.mockResolvedValue(NONADMIN);
    mockUnitAdminFindMany.mockResolvedValue([]);
    const res = await GET(get("http://localhost/x"), { params: Promise.resolve({ code: "meyer_cancer_center" }) });
    expect(res.status).toBe(403);
  });

  it("resolves the latest cycle by the date in its name when none is requested", async () => {
    // As strings, "osra-…" sorts after "infoed-…"; by date the InfoEd cycle is newer.
    mockAwardFindMany.mockImplementation(async (args: { distinct?: unknown }) =>
      args.distinct ? [{ reportingCycle: "osra-2026-07-14" }, { reportingCycle: "infoed-2026-12-05" }] : [],
    );
    await GET(get("http://localhost/x"), { params: Promise.resolve({ code: "meyer_cancer_center" }) });
    expect(mockAwardFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ reportingCycle: "infoed-2026-12-05" }) }),
    );
  });

  it("shapes allocations and computes the derived $ columns", async () => {
    mockGrantFindMany.mockResolvedValue([
      // Case/whitespace differ from the award's projectNumber — the
      // normalize-and-match join must still resolve this.
      { awardNumber: "5 r01   ca000000-01", applId: 999 },
      // A match whose Grant has no applId yet — must not produce a value.
      { awardNumber: "5 R01 CA111111-01", applId: null },
    ]);
    mockAwardFindMany.mockResolvedValue([
      {
        id: "award-1",
        pi: "Test, PI",
        specificFundingSource: "NCI",
        projectNumber: "5 R01 CA000000-01",
        projectTitle: "A cancer project",
        projectStartDate: new Date("2024-01-01T00:00:00Z"),
        projectEndDate: new Date("2028-12-31T00:00:00Z"),
        annualProjectDirectCosts: 200000,
        cancerRelevantPercent: 50,
        cancerRelevantPercentSource: "llm",
        cancerRelevantRationale: "because",
        isPeerReviewed: true,
        grantCwid: "abc1234",
        allocations: [{ id: "alloc-1", programCode: "CB", programPercent: 40, source: "membership" }],
      },
      {
        id: "award-2",
        pi: "Other, PI",
        specificFundingSource: "NCI",
        projectNumber: "5 R01 CA111111-01", // matches a Grant, but its applId is null
        projectTitle: "Another project",
        projectStartDate: new Date("2024-01-01T00:00:00Z"),
        projectEndDate: new Date("2028-12-31T00:00:00Z"),
        annualProjectDirectCosts: 100000,
        cancerRelevantPercent: null,
        cancerRelevantPercentSource: "llm",
        cancerRelevantRationale: null,
        grantCwid: null,
        allocations: [],
      },
      {
        id: "award-3",
        pi: "Third, PI",
        specificFundingSource: "NCI",
        projectNumber: "OCRA-2024-091", // no Grant matches at all
        projectTitle: "Unmatched project",
        projectStartDate: new Date("2024-01-01T00:00:00Z"),
        projectEndDate: new Date("2028-12-31T00:00:00Z"),
        annualProjectDirectCosts: 50000,
        cancerRelevantPercent: null,
        cancerRelevantPercentSource: "llm",
        cancerRelevantRationale: null,
        grantCwid: null,
        allocations: [],
      },
    ]);
    const res = await GET(get("http://localhost/x?cycle=osra-2026-07-14"), {
      params: Promise.resolve({ code: "meyer_cancer_center" }),
    });
    const json = await res.json();
    const award = json.awards[0];
    expect(award.cancerRelevantAnnualProjectDc).toBe(100000); // 200000 * 50%
    expect(award.isPeerReviewed).toBe(true);
    expect(award.allocations[0].programLabel).toBe("Cancer Biology");
    expect(award.allocations[0].annualProgramDirectCosts).toBe(40000); // 100000 * 40%
    expect(award.applId).toBe(999);
    expect(json.awards[1].applId).toBeNull(); // matched Grant, but its applId is null
    expect(json.awards[2].applId).toBeNull(); // no matching Grant at all
  });

  it("resolves Program live from the PI's center membership, falling back to the stored allocation", async () => {
    const award = (id: string, grantCwid: string | null) => ({
      id,
      pi: `PI ${id}`,
      specificFundingSource: "NCI",
      projectNumber: `P-${id}`,
      projectTitle: "t",
      projectStartDate: new Date("2024-01-01T00:00:00Z"),
      projectEndDate: new Date("2028-12-31T00:00:00Z"),
      annualProjectDirectCosts: 100000,
      cancerRelevantPercent: 50,
      cancerRelevantPercentSource: "llm",
      cancerRelevantRationale: null,
      isPeerReviewed: true,
      grantCwid,
      allocations: [{ id: `alloc-${id}`, programCode: "CB", programPercent: 100, source: "membership" }],
    });
    mockAwardFindMany.mockResolvedValue([award("a", "zzz0001"), award("b", "zzz0002"), award("c", null)]);
    // zzz0001 has since moved to CGE; zzz0002 has no program on the roster.
    mockMembershipFindMany.mockResolvedValue([{ cwid: "zzz0001", programCode: "CGE" }]);
    const res = await GET(get("http://localhost/x?cycle=osra-2026-07-14"), {
      params: Promise.resolve({ code: "meyer_cancer_center" }),
    });
    const { awards } = await res.json();
    expect(mockMembershipFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { centerCode: "meyer_cancer_center", cwid: { in: ["zzz0001", "zzz0002"] }, programCode: { not: null } },
      }),
    );
    expect(awards[0].programFrom).toBe("membership");
    expect(awards[0].allocations).toEqual([
      expect.objectContaining({ programCode: "CGE", programLabel: "Cancer Genetics & Epigenetics", programPercent: 100, annualProgramDirectCosts: 50000 }),
    ]);
    expect(awards[1].programFrom).toBe("stored");
    expect(awards[1].allocations[0]).toEqual(expect.objectContaining({ id: "alloc-b", programCode: "CB" }));
    expect(awards[2].programFrom).toBe("stored");
  });

  it("leaves applId null when the same award number resolves to two different Grant.applId values — never guesses", async () => {
    mockGrantFindMany.mockResolvedValue([
      { awardNumber: "5 R01 CA000000-01", applId: 111 },
      // Same normalized award number, a DIFFERENT applId — ambiguous, must
      // not silently pick one (mirrors buildAwardNumberIndex's cwid posture).
      { awardNumber: "5 r01   ca000000-01", applId: 222 },
    ]);
    mockAwardFindMany.mockResolvedValue([
      {
        id: "award-1",
        pi: "Test, PI",
        specificFundingSource: "NCI",
        projectNumber: "5 R01 CA000000-01",
        projectTitle: "A cancer project",
        projectStartDate: new Date("2024-01-01T00:00:00Z"),
        projectEndDate: new Date("2028-12-31T00:00:00Z"),
        annualProjectDirectCosts: 200000,
        cancerRelevantPercent: 50,
        cancerRelevantPercentSource: "llm",
        cancerRelevantRationale: "because",
        grantCwid: "abc1234",
        allocations: [],
      },
    ]);
    const res = await GET(get("http://localhost/x?cycle=osra-2026-07-14"), {
      params: Promise.resolve({ code: "meyer_cancer_center" }),
    });
    const json = await res.json();
    expect(json.awards[0].applId).toBeNull();
  });

  it("still resolves applId when multiple Grant rows share the same award number AND the same applId", async () => {
    mockGrantFindMany.mockResolvedValue([
      { awardNumber: "5 R01 CA000000-01", applId: 999 },
      { awardNumber: "5 r01   ca000000-01", applId: 999 },
    ]);
    mockAwardFindMany.mockResolvedValue([
      {
        id: "award-1",
        pi: "Test, PI",
        specificFundingSource: "NCI",
        projectNumber: "5 R01 CA000000-01",
        projectTitle: "A cancer project",
        projectStartDate: new Date("2024-01-01T00:00:00Z"),
        projectEndDate: new Date("2028-12-31T00:00:00Z"),
        annualProjectDirectCosts: 200000,
        cancerRelevantPercent: 50,
        cancerRelevantPercentSource: "llm",
        cancerRelevantRationale: "because",
        grantCwid: "abc1234",
        allocations: [],
      },
    ]);
    const res = await GET(get("http://localhost/x?cycle=osra-2026-07-14"), {
      params: Promise.resolve({ code: "meyer_cancer_center" }),
    });
    const json = await res.json();
    expect(json.awards[0].applId).toBe(999);
  });
});

describe("PATCH /api/edit/center/[code]/nci-2a/[awardId]", () => {
  const params = () => Promise.resolve({ code: "meyer_cancer_center", awardId: "award-1" });
  const EXISTING = {
    id: "award-1",
    cancerRelevantPercent: 50,
    cancerRelevantPercentSource: "llm",
    allocations: [{ programCode: "CB", programPercent: 100, source: "llm" }],
  };

  beforeEach(() => {
    mockAwardFindUnique.mockResolvedValue(EXISTING);
  });

  it("400s an out-of-range percent", async () => {
    const res = await PATCH(patch({ cancerRelevantPercent: 150 }), { params: params() });
    expect(res.status).toBe(400);
  });

  it("400s allocations that don't sum to 100", async () => {
    const res = await PATCH(
      patch({ allocations: [{ programCode: "CB", programPercent: 60 }] }),
      { params: params() },
    );
    expect(res.status).toBe(400);
  });

  it("400s an invented program code — never trusted", async () => {
    const res = await PATCH(
      patch({ allocations: [{ programCode: "NOT_REAL", programPercent: 100 }] }),
      { params: params() },
    );
    expect(res.status).toBe(400);
  });

  it("404s an award that doesn't belong to this center", async () => {
    mockAwardFindUnique.mockResolvedValue(null);
    const res = await PATCH(patch({ cancerRelevantPercent: 80 }), { params: params() });
    expect(res.status).toBe(404);
  });

  it("403s a non-curator", async () => {
    mockGetEditSession.mockResolvedValue(NONADMIN);
    mockUnitAdminFindMany.mockResolvedValue([]);
    const res = await PATCH(patch({ cancerRelevantPercent: 80 }), { params: params() });
    expect(res.status).toBe(403);
  });

  it("saves a reviewer note alone — trimmed, no source change, audited with before/after", async () => {
    mockAwardFindUnique.mockResolvedValue({ ...EXISTING, reviewerNote: null });
    const res = await PATCH(patch({ reviewerNote: "  Half basic biology  " }), { params: params() });
    expect(res.status).toBe(200);
    const data = mockTxAwardUpdate.mock.calls[0][0].data;
    expect(data).toEqual({ reviewerNote: "Half basic biology" });
    expect(mockExecuteRaw).toHaveBeenCalledTimes(1);
  });

  it("a blank or null note clears it", async () => {
    mockAwardFindUnique.mockResolvedValue({ ...EXISTING, reviewerNote: "old" });
    await PATCH(patch({ reviewerNote: "   " }), { params: params() });
    expect(mockTxAwardUpdate.mock.calls[0][0].data).toEqual({ reviewerNote: null });
    await PATCH(patch({ reviewerNote: null }), { params: params() });
    expect(mockTxAwardUpdate.mock.calls[1][0].data).toEqual({ reviewerNote: null });
  });

  it("400s a non-string or over-long note", async () => {
    expect((await PATCH(patch({ reviewerNote: 5 }), { params: params() })).status).toBe(400);
    expect((await PATCH(patch({ reviewerNote: "x".repeat(2001) }), { params: params() })).status).toBe(400);
    expect(mockTxAwardUpdate).not.toHaveBeenCalled();
  });

  it("saves trainee slots alone, audited; null clears; a non-integer or out-of-range value 400s", async () => {
    mockAwardFindUnique.mockResolvedValue({ ...EXISTING, traineeSlots: null });
    const res = await PATCH(patch({ traineeSlots: 6 }), { params: params() });
    expect(res.status).toBe(200);
    expect(mockTxAwardUpdate.mock.calls[0][0].data).toEqual({ traineeSlots: 6 });
    expect(mockExecuteRaw).toHaveBeenCalledTimes(1);
    expect(await res.json()).toMatchObject({ fieldsChanged: ["traineeSlots"] });
    await PATCH(patch({ traineeSlots: null }), { params: params() });
    expect(mockTxAwardUpdate.mock.calls[1][0].data).toEqual({ traineeSlots: null });
    for (const bad of [2.5, -1, 1000, "6"]) {
      expect((await PATCH(patch({ traineeSlots: bad }), { params: params() })).status).toBe(400);
    }
    expect(mockTxAwardUpdate).toHaveBeenCalledTimes(2);
  });

  it("saves the NCE flag alone, audited; a non-boolean 400s", async () => {
    mockAwardFindUnique.mockResolvedValue({ ...EXISTING, isNce: false });
    const res = await PATCH(patch({ isNce: true }), { params: params() });
    expect(res.status).toBe(200);
    expect(mockTxAwardUpdate.mock.calls[0][0].data).toEqual({ isNce: true });
    expect(mockExecuteRaw).toHaveBeenCalledTimes(1);
    expect(await res.json()).toMatchObject({ fieldsChanged: ["isNce"] });
    for (const bad of ["true", 1, null]) {
      expect((await PATCH(patch({ isNce: bad }), { params: params() })).status).toBe(400);
    }
    expect(mockTxAwardUpdate).toHaveBeenCalledTimes(1);
  });

  it("saves the DT2A comment as human, audited; blank clears; too long or non-string 400s", async () => {
    mockAwardFindUnique.mockResolvedValue({ ...EXISTING, dt2aComment: "AI text" });
    const res = await PATCH(patch({ dt2aComment: "  Aim 2 only " }), { params: params() });
    expect(res.status).toBe(200);
    expect(mockTxAwardUpdate.mock.calls[0][0].data).toEqual({ dt2aComment: "Aim 2 only", dt2aCommentSource: "human" });
    expect(mockExecuteRaw).toHaveBeenCalledTimes(1);
    await PATCH(patch({ dt2aComment: "  " }), { params: params() });
    expect(mockTxAwardUpdate.mock.calls[1][0].data).toEqual({ dt2aComment: null, dt2aCommentSource: "human" });
    for (const bad of ["x".repeat(61), 5, false]) {
      expect((await PATCH(patch({ dt2aComment: bad }), { params: params() })).status).toBe(400);
    }
    expect(mockTxAwardUpdate).toHaveBeenCalledTimes(2);
  });

  it("saves the grant's disease areas as human, audited; an invalid pair 400s", async () => {
    const res = await PATCH(patch({ grantDisease: { codes: ["SKIN", "GI_PANCREAS"], primary: "GI_PANCREAS" } }), {
      params: params(),
    });
    expect(res.status).toBe(200);
    expect(mockTxAwardUpdate.mock.calls[0][0].data).toEqual({
      diseaseCodes: ["GI_PANCREAS", "SKIN"],
      diseasePrimary: "GI_PANCREAS",
      diseaseSource: "human",
    });
    expect(mockExecuteRaw).toHaveBeenCalledTimes(1);
    for (const bad of [null, "SKIN", { codes: ["SKIN"], primary: "MULTI" }, { codes: ["NOPE"], primary: "NOPE" }, { codes: [] }]) {
      expect((await PATCH(patch({ grantDisease: bad }), { params: params() })).status).toBe(400);
    }
    expect(mockTxAwardUpdate).toHaveBeenCalledTimes(1);
  });

  it("saves a percent and a note together", async () => {
    const res = await PATCH(patch({ cancerRelevantPercent: 60, reviewerNote: "Aim 2 only" }), { params: params() });
    expect(res.status).toBe(200);
    expect(mockTxAwardUpdate.mock.calls[0][0].data).toMatchObject({
      cancerRelevantPercent: 60,
      cancerRelevantPercentSource: "human",
      reviewerNote: "Aim 2 only",
    });
  });

  it("overrides the percent only — sets source:human, leaves allocations untouched", async () => {
    const res = await PATCH(patch({ cancerRelevantPercent: 80 }), { params: params() });
    expect(res.status).toBe(200);
    const data = mockTxAwardUpdate.mock.calls[0][0].data;
    expect(data.cancerRelevantPercent).toBe(80);
    expect(data.cancerRelevantPercentSource).toBe("human");
    expect(data.allocations).toBeUndefined();
    expect(mockExecuteRaw).toHaveBeenCalledTimes(1); // one audit row
  });

  it("overrides allocations only — sets source:human on the new rows, leaves percent untouched", async () => {
    const res = await PATCH(
      patch({ allocations: [{ programCode: "CGE", programPercent: 100 }] }),
      { params: params() },
    );
    expect(res.status).toBe(200);
    const data = mockTxAwardUpdate.mock.calls[0][0].data;
    expect(data.cancerRelevantPercent).toBeUndefined();
    expect(data.allocations.create[0]).toMatchObject({ programCode: "CGE", programPercent: 100, source: "human" });
  });

  it("a null programCode (explicit 'no program fits') is allowed through", async () => {
    const res = await PATCH(
      patch({ allocations: [{ programCode: null, programPercent: 100 }] }),
      { params: params() },
    );
    expect(res.status).toBe(200);
  });

  it("403s a non-curator BEFORE validating the body — an invented code must not leak via 400-vs-403", async () => {
    mockGetEditSession.mockResolvedValue(NONADMIN);
    mockUnitAdminFindMany.mockResolvedValue([]);
    const res = await PATCH(
      patch({ allocations: [{ programCode: "TOTALLY_MADE_UP", programPercent: 100 }] }),
      { params: params() },
    );
    // 403, not 400 — an unauthorized caller can't use the status code to learn
    // whether a guessed program code is real. The centerProgram lookup that
    // would distinguish them must never run before authz.
    expect(res.status).toBe(403);
    expect(mockCenterProgramFindMany).not.toHaveBeenCalled();
  });

  it("400s a per-row allocation outside [0,100] even when the set still sums to 100", async () => {
    const res = await PATCH(
      patch({
        allocations: [
          { programCode: "CB", programPercent: 150 },
          { programCode: "CGE", programPercent: -50 },
        ],
      }),
      { params: params() },
    );
    expect(res.status).toBe(400);
  });
});
