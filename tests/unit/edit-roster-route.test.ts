/**
 * #540 Phase 5b — /api/edit/roster.
 *
 *  - Curator adds/removes a `CenterMembership` row.
 *  - Curator-on-dept cascades to a manually-created division roster.
 *  - LDAP-sourced (`source='ED'`) division → 400 no_manual_roster (edge 14).
 *  - Department `unitType` is rejected (no manual roster).
 *  - Non-admin → 403 not_curator.
 *  - Re-adding an existing member → 200 no-op (changed:false), no DB write.
 *  - Removing a non-member → 200 no-op (changed:false), no DB write.
 *  - Audit row records `roster_change`.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  mockGetEditSession,
  mockTransaction,
  mockExecuteRaw,
  mockCenterFindUnique,
  mockDivisionFindUnique,
  mockUnitAdminFindMany,
  mockCenterMembershipFindUnique,
  mockDivisionMembershipFindUnique,
  mockCenterProgramFindMany,
  mockTxCenterMembershipCreate,
  mockTxCenterMembershipDelete,
  mockTxCenterMembershipUpsert,
  mockTxOrgUnitRoleFindUnique,
  mockTxDivisionMembershipCreate,
  mockTxDivisionMembershipDelete,
  mockReflectUnitChange,
  mockScholarFindUnique,
} = vi.hoisted(() => ({
  mockGetEditSession: vi.fn(),
  mockTransaction: vi.fn(),
  mockExecuteRaw: vi.fn(),
  mockCenterFindUnique: vi.fn(),
  mockDivisionFindUnique: vi.fn(),
  mockUnitAdminFindMany: vi.fn(),
  mockCenterMembershipFindUnique: vi.fn(),
  mockDivisionMembershipFindUnique: vi.fn(),
  mockCenterProgramFindMany: vi.fn(),
  mockTxCenterMembershipCreate: vi.fn(),
  mockTxCenterMembershipDelete: vi.fn(),
  mockTxCenterMembershipUpsert: vi.fn(),
  mockTxOrgUnitRoleFindUnique: vi.fn(),
  mockTxDivisionMembershipCreate: vi.fn(),
  mockTxDivisionMembershipDelete: vi.fn(),
  mockReflectUnitChange: vi.fn(),
  mockScholarFindUnique: vi.fn(),
}));

// `readEditRequest` resolves identity through the #637 effective-identity seam.
// Drive it from the same `mockGetEditSession` knob (non-impersonating: real ==
// effective, so `actor_cwid` is this cwid and `impersonatedCwid` stays null).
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
// A Cornell NetID's writes fall back to its partner session (allowPartner).
vi.mock("@/lib/auth/partner-login", () => ({
  getPartnerEditSession: vi.fn(async () => {
    const s = await mockGetEditSession();
    return s?.cwid.includes("@") ? s : null;
  }),
}));
vi.mock("@/lib/db", () => ({
  db: {
    read: {
      center: { findUnique: mockCenterFindUnique },
      division: { findUnique: mockDivisionFindUnique },
      unitAdmin: { findMany: mockUnitAdminFindMany },
      centerMembership: { findUnique: mockCenterMembershipFindUnique },
      divisionMembership: { findUnique: mockDivisionMembershipFindUnique },
      centerProgram: { findMany: mockCenterProgramFindMany },
      scholar: { findUnique: mockScholarFindUnique },
    },
    write: { $transaction: mockTransaction },
  },
}));
vi.mock("@/lib/edit/revalidation", () => ({
  reflectUnitChange: mockReflectUnitChange,
}));

import { POST } from "@/app/api/edit/roster/route";

const CURATOR = { cwid: "cur001", isSuperuser: false };
const NONADMIN = { cwid: "non001", isSuperuser: false };

const mockTxCenterRoleCreateMany = vi.fn();
// #2557 Phase E — the gate's read, inside the same tx. Defaults to `[]`
// (unrestricted) in `beforeEach` below, matching the real empty-table
// behavior every existing test here implicitly relies on.
const mockTxOrgUnitRoleScopeFindMany = vi.fn();

const fakeTx = {
  centerMembership: {
    create: mockTxCenterMembershipCreate,
    delete: mockTxCenterMembershipDelete,
    upsert: mockTxCenterMembershipUpsert,
  },
  // #2542 — a membership write seeds this center's role vocabulary first, so
  // `membership_role_key`'s FK resolves even before the Phase 1 backfill runs.
  // `findUnique` backs the new `membershipRoleKey` vocabulary-group check.
  orgUnitRole: { createMany: mockTxCenterRoleCreateMany, findUnique: mockTxOrgUnitRoleFindUnique },
  // #2557 Phase E — `handleCenter`'s allowlist gate reads this before any
  // write.
  orgUnitRoleScope: { findMany: mockTxOrgUnitRoleScopeFindMany },
  divisionMembership: {
    create: mockTxDivisionMembershipCreate,
    delete: mockTxDivisionMembershipDelete,
  },
  $executeRaw: mockExecuteRaw,
};

/** A blank CenterMembership snapshot row — the create/upsert mocks resolve this
 *  so the route's audit snapshot() has a row to read. */
const BLANK_ROW = {
  cwid: "fac001",
  membershipType: null,
  programCode: null,
  startDate: null,
  endDate: null,
};

function post(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/edit/roster", {
    method: "POST",
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockGetEditSession.mockResolvedValue(CURATOR);
  mockTransaction.mockImplementation(async (cb: (tx: typeof fakeTx) => unknown) => cb(fakeTx));
  mockExecuteRaw.mockResolvedValue(1);
  mockCenterFindUnique.mockResolvedValue({ code: "MEYER", slug: "meyer" });
  mockDivisionFindUnique.mockResolvedValue({
    code: "CARDIO",
    slug: "cardiology",
    source: "manual",
    deptCode: "MED",
    department: { slug: "medicine" },
  });
  mockCenterMembershipFindUnique.mockResolvedValue(null);
  mockDivisionMembershipFindUnique.mockResolvedValue(null);
  mockCenterProgramFindMany.mockResolvedValue([]);
  mockTxCenterMembershipCreate.mockResolvedValue(BLANK_ROW);
  mockScholarFindUnique.mockResolvedValue({
    roleCategory: "full_time_faculty",
    deletedAt: null,
    status: "active",
  });
  mockTxCenterMembershipUpsert.mockResolvedValue(BLANK_ROW);
  mockTxCenterMembershipDelete.mockResolvedValue(BLANK_ROW);
  mockTxOrgUnitRoleScopeFindMany.mockResolvedValue([]);
  // Default: any `membershipRoleKey` the tests exercise resolves as a real
  // MEMBERSHIP-group vocabulary row. Individual tests override this to
  // exercise the unknown-key / wrong-group rejections.
  mockTxOrgUnitRoleFindUnique.mockResolvedValue({ roleGroup: "membership" });
  mockUnitAdminFindMany.mockResolvedValue([
    { entityType: "center", entityId: "MEYER", role: "curator" },
  ]);
});

describe("/api/edit/roster — center", () => {
  it("Curator adds a member to a center", async () => {
    const res = await POST(
      post({ unitType: "center", unitCode: "MEYER", cwid: "fac001", action: "add" }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, changed: true });
    expect(mockTxCenterMembershipCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        // #2542 — a row the roster editor creates IS a roster member, so it
        // carries the `member` role even with no `membershipType` in the body.
        // A NULL `membershipRoleKey` would mean "leadership only, not on the
        // roster" and would hide them from every member count.
        data: {
          centerCode: "MEYER",
          cwid: "fac001",
          source: "manual-ui",
          membershipRoleKey: "member",
        },
      }),
    );
    expect(mockReflectUnitChange).toHaveBeenCalledWith(
      expect.objectContaining({ unitKind: "center", unitSlug: "meyer" }),
    );
  });

  it("#1827 — add reports publiclyListed per the public center-roster gate", async () => {
    const add = async () =>
      (await POST(
        post({ unitType: "center", unitCode: "MEYER", cwid: "fac001", action: "add" }),
      ).then((r) => r.json())) as { ok: boolean; changed: boolean; publiclyListed?: boolean };

    // Active, publicly-displayed scholar → listed.
    expect(await add()).toMatchObject({ ok: true, changed: true, publiclyListed: true });

    // Each silent-drop class still ADDS (200, row written) but is flagged.
    for (const scholar of [
      null, // no Scholar row (staff, student, non-WCM, ED record not landed)
      { roleCategory: "full_time_faculty", deletedAt: new Date("2026-01-01"), status: "active" },
      { roleCategory: "full_time_faculty", deletedAt: null, status: "suppressed" },
      { roleCategory: "doctoral_student_phd", deletedAt: null, status: "active" },
    ]) {
      mockScholarFindUnique.mockResolvedValueOnce(scholar);
      expect(await add()).toMatchObject({ ok: true, changed: true, publiclyListed: false });
    }
    expect(mockTxCenterMembershipCreate).toHaveBeenCalledTimes(5);
  });

  it("Re-adding an existing member → 200 no-op (no DB write)", async () => {
    mockCenterMembershipFindUnique.mockResolvedValue({ cwid: "fac001" });
    const res = await POST(
      post({ unitType: "center", unitCode: "MEYER", cwid: "fac001", action: "add" }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, changed: false });
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("Removing a non-member → 200 no-op", async () => {
    const res = await POST(
      post({ unitType: "center", unitCode: "MEYER", cwid: "fac001", action: "remove" }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, changed: false });
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("Non-admin → 403 not_curator", async () => {
    mockGetEditSession.mockResolvedValue(NONADMIN);
    mockUnitAdminFindMany.mockResolvedValue([]);
    const res = await POST(
      post({ unitType: "center", unitCode: "MEYER", cwid: "fac001", action: "add" }),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ ok: false, error: "not_curator" });
  });

  it("a center leader is still 403 with LEADER_REPORT_ACCESS on (leaders view reports, never the roster)", async () => {
    const prev = process.env.LEADER_REPORT_ACCESS;
    process.env.LEADER_REPORT_ACCESS = "on";
    try {
      mockGetEditSession.mockResolvedValue({ cwid: "lead001", isSuperuser: false });
      mockUnitAdminFindMany.mockResolvedValue([]);
      const res = await POST(
        post({ unitType: "center", unitCode: "MEYER", cwid: "fac001", action: "add" }),
      );
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ ok: false, error: "not_curator" });
      expect(mockTransaction).not.toHaveBeenCalled();
    } finally {
      if (prev === undefined) delete process.env.LEADER_REPORT_ACCESS;
      else process.env.LEADER_REPORT_ACCESS = prev;
    }
  });
});

describe("/api/edit/roster — division", () => {
  beforeEach(() => {
    mockUnitAdminFindMany.mockResolvedValue([
      { entityType: "division", entityId: "CARDIO", role: "curator" },
    ]);
  });

  it("a Cornell NetID curator can't write a division roster (center only)", async () => {
    mockGetEditSession.mockResolvedValue({ cwid: "zq99@cornell.edu", isSuperuser: false, isCommsSteward: false });
    const res = await POST(
      post({ unitType: "division", unitCode: "CARDIO", cwid: "fac001", action: "add" }),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "partner_readonly" });
    expect(mockTxDivisionMembershipCreate).not.toHaveBeenCalled();
  });

  it("Curator-on-division adds a member to a manually-created division", async () => {
    const res = await POST(
      post({ unitType: "division", unitCode: "CARDIO", cwid: "fac001", action: "add" }),
    );
    expect(res.status).toBe(200);
    expect(mockTxDivisionMembershipCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { divisionCode: "CARDIO", cwid: "fac001", source: "manual-ui" },
      }),
    );
    expect(mockReflectUnitChange).toHaveBeenCalledWith(
      expect.objectContaining({
        unitKind: "division",
        unitSlug: "cardiology",
        parentDeptSlug: "medicine",
      }),
    );
  });

  it("LDAP-sourced (source='ED') division → 400 no_manual_roster (edge 14)", async () => {
    mockDivisionFindUnique.mockResolvedValue({
      code: "CARDIO",
      slug: "cardiology",
      source: "ED",
      deptCode: "MED",
      department: { slug: "medicine" },
    });
    const res = await POST(
      post({ unitType: "division", unitCode: "CARDIO", cwid: "fac001", action: "add" }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, error: "no_manual_roster" });
  });

  it("Curator-on-dept cascades to a manually-created division", async () => {
    mockUnitAdminFindMany.mockResolvedValue([
      { entityType: "department", entityId: "MED", role: "curator" },
    ]);
    const res = await POST(
      post({ unitType: "division", unitCode: "CARDIO", cwid: "fac001", action: "add" }),
    );
    expect(res.status).toBe(200);
  });

  it("Division not found → 400 unit_not_found", async () => {
    mockDivisionFindUnique.mockResolvedValue(null);
    const res = await POST(
      post({ unitType: "division", unitCode: "GHOST", cwid: "fac001", action: "add" }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, error: "unit_not_found" });
  });
});

describe("/api/edit/roster — input validation", () => {
  it("department unitType → 400 invalid_unit_type", async () => {
    const res = await POST(
      post({ unitType: "department", unitCode: "MED", cwid: "fac001", action: "add" }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, error: "invalid_unit_type" });
  });

  it("invalid cwid format → 400 invalid_cwid", async () => {
    const res = await POST(
      post({ unitType: "center", unitCode: "MEYER", cwid: "bad!!", action: "add" }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, error: "invalid_cwid" });
  });

  it("invalid action → 400 invalid_action", async () => {
    const res = await POST(
      post({ unitType: "center", unitCode: "MEYER", cwid: "fac001", action: "toggle" }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, error: "invalid_action" });
  });
});

describe("/api/edit/roster — #552 set action + extended fields", () => {
  it("set upserts a center membership with type + program + dates", async () => {
    mockCenterProgramFindMany.mockResolvedValue([{ code: "CT" }, { code: "CB" }]);
    const res = await POST(
      post({
        unitType: "center",
        unitCode: "MEYER",
        cwid: "fac001",
        action: "set",
        membershipType: "research",
        programCode: "CT",
        startDate: "2024-07-01",
        endDate: null,
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, changed: true });
    const call = mockTxCenterMembershipUpsert.mock.calls[0][0];
    expect(call.update).toMatchObject({ membershipType: "research", programCode: "CT", endDate: null });
    expect(call.update.startDate).toBeInstanceOf(Date);
    expect(call.create).toMatchObject({ centerCode: "MEYER", cwid: "fac001", source: "manual-ui" });
  });

  it("set with explicit null clears a field (partial body)", async () => {
    const res = await POST(
      post({ unitType: "center", unitCode: "MEYER", cwid: "fac001", action: "set", membershipType: null }),
    );
    expect(res.status).toBe(200);
    const call = mockTxCenterMembershipUpsert.mock.calls[0][0];
    // #2542 — `membershipType` is DERIVED. Clearing it means "unclassified",
    // which is the `member` role, and `member` derives straight back to a null
    // enum — so the public badge and type facet see exactly what they saw before.
    expect(call.update).toEqual({ membershipRoleKey: "member", membershipType: null });
  });

  it("programCode on a center with no taxonomy → 400 no_taxonomy", async () => {
    mockCenterProgramFindMany.mockResolvedValue([]);
    const res = await POST(
      post({ unitType: "center", unitCode: "MEYER", cwid: "fac001", action: "set", programCode: "CT" }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, error: "no_taxonomy" });
  });

  it("programCode not in the center's taxonomy → 400 invalid_program_code", async () => {
    mockCenterProgramFindMany.mockResolvedValue([{ code: "CB" }]);
    const res = await POST(
      post({ unitType: "center", unitCode: "MEYER", cwid: "fac001", action: "set", programCode: "ZZ" }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, error: "invalid_program_code" });
  });

  it("endDate before startDate → 400 invalid_date_range", async () => {
    const res = await POST(
      post({
        unitType: "center",
        unitCode: "MEYER",
        cwid: "fac001",
        action: "set",
        startDate: "2025-01-01",
        endDate: "2024-01-01",
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, error: "invalid_date_range" });
  });

  it("malformed date → 400 invalid_date", async () => {
    const res = await POST(
      post({ unitType: "center", unitCode: "MEYER", cwid: "fac001", action: "set", startDate: "07/01/2024" }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, error: "invalid_date" });
  });

  it("invalid membershipType → 400 invalid_membership_type", async () => {
    const res = await POST(
      post({ unitType: "center", unitCode: "MEYER", cwid: "fac001", action: "set", membershipType: "faculty" }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, error: "invalid_membership_type" });
  });

  it("extended fields on a division → 400 roster_field_center_only", async () => {
    mockUnitAdminFindMany.mockResolvedValue([
      { entityType: "division", entityId: "CARDIO", role: "curator" },
    ]);
    const res = await POST(
      post({ unitType: "division", unitCode: "CARDIO", cwid: "fac001", action: "set", programCode: "CT" }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, error: "roster_field_center_only" });
  });

  it("set on a division with no extended fields upserts the base row", async () => {
    mockUnitAdminFindMany.mockResolvedValue([
      { entityType: "division", entityId: "CARDIO", role: "curator" },
    ]);
    const res = await POST(
      post({ unitType: "division", unitCode: "CARDIO", cwid: "fac001", action: "set" }),
    );
    expect(res.status).toBe(200);
    expect(mockTxDivisionMembershipCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { divisionCode: "CARDIO", cwid: "fac001", source: "manual-ui" } }),
    );
  });
});

describe("/api/edit/roster — membershipRoleKey (CHPC fellow roles)", () => {
  it("set with a real membership-group key upserts membershipRoleKey + derived membershipType", async () => {
    mockTxOrgUnitRoleFindUnique.mockResolvedValue({ roleGroup: "membership" });
    const res = await POST(
      post({
        unitType: "center",
        unitCode: "MEYER",
        cwid: "fac001",
        action: "set",
        membershipRoleKey: "core_faculty",
      }),
    );
    expect(res.status).toBe(200);
    const call = mockTxCenterMembershipUpsert.mock.calls[0][0];
    expect(call.update).toEqual({ membershipRoleKey: "core_faculty", membershipType: null });
    expect(mockTxOrgUnitRoleFindUnique).toHaveBeenCalledWith({
      where: { entityType_key: { entityType: "center", key: "core_faculty" } },
      select: { roleGroup: true },
    });
  });

  it("membershipRoleKey null normalizes to 'member'", async () => {
    const res = await POST(
      post({ unitType: "center", unitCode: "MEYER", cwid: "fac001", action: "set", membershipRoleKey: null }),
    );
    expect(res.status).toBe(200);
    const call = mockTxCenterMembershipUpsert.mock.calls[0][0];
    expect(call.update).toEqual({ membershipRoleKey: "member", membershipType: null });
  });

  it("an unknown membershipRoleKey → 400 invalid_membership_role_key, no write", async () => {
    mockTxOrgUnitRoleFindUnique.mockResolvedValue(null);
    const res = await POST(
      post({
        unitType: "center",
        unitCode: "MEYER",
        cwid: "fac001",
        action: "set",
        membershipRoleKey: "not_a_real_role",
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, error: "invalid_membership_role_key" });
    expect(mockTxCenterMembershipUpsert).not.toHaveBeenCalled();
  });

  it("a LEADERSHIP-group key → 400 invalid_membership_role_key (not offered as a roster role)", async () => {
    mockTxOrgUnitRoleFindUnique.mockResolvedValue({ roleGroup: "leadership" });
    const res = await POST(
      post({
        unitType: "center",
        unitCode: "MEYER",
        cwid: "fac001",
        action: "set",
        membershipRoleKey: "director",
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, error: "invalid_membership_role_key" });
    expect(mockTxCenterMembershipUpsert).not.toHaveBeenCalled();
  });

  it("both membershipType and membershipRoleKey present → 400, no transaction", async () => {
    const res = await POST(
      post({
        unitType: "center",
        unitCode: "MEYER",
        cwid: "fac001",
        action: "set",
        membershipType: "research",
        membershipRoleKey: "core_faculty",
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, error: "invalid_membership_role_key" });
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("membershipRoleKey on a division → 400 roster_field_center_only", async () => {
    mockUnitAdminFindMany.mockResolvedValue([
      { entityType: "division", entityId: "CARDIO", role: "curator" },
    ]);
    const res = await POST(
      post({
        unitType: "division",
        unitCode: "CARDIO",
        cwid: "fac001",
        action: "set",
        membershipRoleKey: "core_faculty",
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, error: "roster_field_center_only" });
  });
});
