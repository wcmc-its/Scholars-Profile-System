/**
 * #540 Phase 5b — /api/edit/grant.
 *
 *  - Owner grants `curator` within their subtree → 200.
 *  - Owner grants `owner` within their subtree → 200 (owner→owner permitted,
 *    Amendment 1 § A1.4 C).
 *  - Curator tries to grant → 403 authority_violation (T1).
 *  - Out-of-subtree grant by an Owner → 403 scope_violation (T2).
 *  - Superuser grants any role on any unit → 200.
 *  - Revoke uses the same predicate; revoke of a non-existent row → 200 no-op.
 *  - Self-revoke by a non-Superuser → 403 cannot_revoke_self (T7 footgun).
 *  - Unit not found → 400 unit_not_found.
 *  - Audit row records `grant_change` with `target_entity_type` + role.
 *
 * #728 Phase C — the ED-locked gate (§ 2.2 #3 / § 5 MUST-7):
 *  - Non-superuser revoke of a `source LIKE 'ED:%'` row → 403 ed_locked, no write.
 *  - Non-superuser re-grant (role change) of an ED row → 403 ed_locked, no write.
 *  - Superuser action on an ED row → 403 ed_locked (read-only for everyone).
 *  - Non-ED ("manual") row is unaffected (regression).
 */
import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  mockGetEditSession,
  mockTransaction,
  mockExecuteRaw,
  mockDepartmentFindUnique,
  mockDivisionFindUnique,
  mockCenterFindUnique,
  mockCoreFindUnique,
  mockUnitAdminFindMany,
  mockUnitAdminFindUnique,
  mockTxUnitAdminUpsert,
  mockTxUnitAdminDelete,
  mockReflectUnitChange,
} = vi.hoisted(() => ({
  mockGetEditSession: vi.fn(),
  mockTransaction: vi.fn(),
  mockExecuteRaw: vi.fn(),
  mockDepartmentFindUnique: vi.fn(),
  mockDivisionFindUnique: vi.fn(),
  mockCenterFindUnique: vi.fn(),
  mockCoreFindUnique: vi.fn(),
  mockUnitAdminFindMany: vi.fn(),
  mockUnitAdminFindUnique: vi.fn(),
  mockTxUnitAdminUpsert: vi.fn(),
  mockTxUnitAdminDelete: vi.fn(),
  mockReflectUnitChange: vi.fn(),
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
  // A NetID session (`netid@cornell.edu`) signs in through the partner path.
  getPartnerNetid: vi.fn(async () => {
    const s = await mockGetEditSession();
    return s?.cwid.endsWith("@cornell.edu") ? s.cwid.slice(0, -"@cornell.edu".length) : null;
  }),
}));
vi.mock("@/lib/db", () => ({
  db: {
    read: {
      department: { findUnique: mockDepartmentFindUnique },
      division: { findUnique: mockDivisionFindUnique },
      center: { findUnique: mockCenterFindUnique },
      core: { findUnique: mockCoreFindUnique },
      unitAdmin: {
        findMany: mockUnitAdminFindMany,
        findUnique: mockUnitAdminFindUnique,
      },
    },
    write: { $transaction: mockTransaction },
  },
}));
vi.mock("@/lib/edit/revalidation", () => ({
  reflectUnitChange: mockReflectUnitChange,
}));

import { POST } from "@/app/api/edit/grant/route";

const OWNER = { cwid: "own001", isSuperuser: false };
const CURATOR = { cwid: "cur001", isSuperuser: false };
const NONADMIN = { cwid: "non001", isSuperuser: false };
const SUPERUSER = { cwid: "sup001", isSuperuser: true };
// 2026-08-26 policy widening (decision #3) — full access-management parity,
// with NO unit_admin row of their own.
const STEWARD = { cwid: "stw001", isSuperuser: false, isCommsSteward: true };

const fakeTx = {
  unitAdmin: { upsert: mockTxUnitAdminUpsert, delete: mockTxUnitAdminDelete },
  $executeRaw: mockExecuteRaw,
};

function post(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/edit/grant", {
    method: "POST",
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockGetEditSession.mockResolvedValue(OWNER);
  mockTransaction.mockImplementation(async (cb: (tx: typeof fakeTx) => unknown) => cb(fakeTx));
  mockExecuteRaw.mockResolvedValue(1);
  mockDepartmentFindUnique.mockResolvedValue({ code: "MED", slug: "medicine" });
  mockDivisionFindUnique.mockResolvedValue({
    code: "CARDIO",
    slug: "cardiology",
    deptCode: "MED",
    department: { slug: "medicine" },
  });
  mockCenterFindUnique.mockResolvedValue({ code: "MEYER", slug: "meyer" });
  mockCoreFindUnique.mockResolvedValue({ id: "2" });
  mockUnitAdminFindMany.mockResolvedValue([
    { entityType: "department", entityId: "MED", role: "owner" },
  ]);
  mockUnitAdminFindUnique.mockResolvedValue(null);
  mockTxUnitAdminUpsert.mockResolvedValue({});
  mockTxUnitAdminDelete.mockResolvedValue({});
});

describe("/api/edit/grant", () => {
  it("Owner grants curator within their subtree", async () => {
    const res = await POST(
      post({
        entityType: "department",
        entityId: "MED",
        cwid: "new001",
        role: "curator",
        action: "grant",
      }),
    );
    expect(res.status).toBe(200);
    expect(mockTxUnitAdminUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          entityType: "department",
          entityId: "MED",
          cwid: "new001",
          role: "curator",
          grantedBy: "own001",
        }),
      }),
    );
    expect(mockReflectUnitChange).toHaveBeenCalledWith(
      expect.objectContaining({ unitKind: "department", unitSlug: "medicine" }),
    );
  });

  it("Owner grants owner within their subtree (owner→owner permitted, A1.4 C)", async () => {
    const res = await POST(
      post({
        entityType: "department",
        entityId: "MED",
        cwid: "new001",
        role: "owner",
        action: "grant",
      }),
    );
    expect(res.status).toBe(200);
  });

  it("Owner's grant cascades into a child division", async () => {
    const res = await POST(
      post({
        entityType: "division",
        entityId: "CARDIO",
        cwid: "new001",
        role: "curator",
        action: "grant",
      }),
    );
    expect(res.status).toBe(200);
  });

  it("Curator tries to grant → 403 authority_violation (T1)", async () => {
    mockGetEditSession.mockResolvedValue(CURATOR);
    mockUnitAdminFindMany.mockResolvedValue([
      { entityType: "department", entityId: "MED", role: "curator" },
    ]);
    const res = await POST(
      post({
        entityType: "department",
        entityId: "MED",
        cwid: "new001",
        role: "curator",
        action: "grant",
      }),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ ok: false, error: "authority_violation" });
  });

  it("Out-of-subtree grant → 403 scope_violation (T2)", async () => {
    mockGetEditSession.mockResolvedValue(NONADMIN);
    mockUnitAdminFindMany.mockResolvedValue([]);
    const res = await POST(
      post({
        entityType: "department",
        entityId: "MED",
        cwid: "new001",
        role: "curator",
        action: "grant",
      }),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ ok: false, error: "scope_violation" });
  });

  it("Superuser grants any role on any unit", async () => {
    mockGetEditSession.mockResolvedValue(SUPERUSER);
    mockUnitAdminFindMany.mockResolvedValue([]);
    const res = await POST(
      post({
        entityType: "center",
        entityId: "MEYER",
        cwid: "new001",
        role: "owner",
        action: "grant",
      }),
    );
    expect(res.status).toBe(200);
  });

  // 2026-08-26 policy widening (decision #3) — a comms_steward grants any
  // role on any unit even with NO unit_admin row of their own.
  it("comms_steward grants owner on a unit with no unit_admin row of their own", async () => {
    mockGetEditSession.mockResolvedValue(STEWARD);
    mockUnitAdminFindMany.mockResolvedValue([]);
    const res = await POST(
      post({
        entityType: "center",
        entityId: "MEYER",
        cwid: "new001",
        role: "owner",
        action: "grant",
      }),
    );
    expect(res.status).toBe(200);
    expect(mockTxUnitAdminUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          entityType: "center",
          entityId: "MEYER",
          cwid: "new001",
          role: "owner",
          grantedBy: "stw001",
        }),
      }),
    );
  });

  it("Revoke uses the same predicate; revoke of non-existent row → 200 no-op", async () => {
    const res = await POST(
      post({
        entityType: "department",
        entityId: "MED",
        cwid: "ghost",
        role: "curator",
        action: "revoke",
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, changed: false });
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("Owner revokes a grant (writes the delete + audit row)", async () => {
    mockUnitAdminFindUnique.mockResolvedValue({
      role: "curator",
      grantedBy: "own001",
      source: "manual",
    });
    const res = await POST(
      post({
        entityType: "department",
        entityId: "MED",
        cwid: "rev001",
        role: "curator",
        action: "revoke",
      }),
    );
    expect(res.status).toBe(200);
    expect(mockTxUnitAdminDelete).toHaveBeenCalledOnce();
    expect(mockExecuteRaw).toHaveBeenCalledOnce();
  });

  it("Self-revoke by a non-Superuser → 403 cannot_revoke_self (T7 footgun)", async () => {
    const res = await POST(
      post({
        entityType: "department",
        entityId: "MED",
        cwid: OWNER.cwid,
        role: "owner",
        action: "revoke",
      }),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ ok: false, error: "cannot_revoke_self" });
  });

  it("Superuser self-revoke is allowed (backstop)", async () => {
    mockGetEditSession.mockResolvedValue(SUPERUSER);
    mockUnitAdminFindUnique.mockResolvedValue({
      role: "owner",
      grantedBy: SUPERUSER.cwid,
      source: "manual",
    });
    const res = await POST(
      post({
        entityType: "department",
        entityId: "MED",
        cwid: SUPERUSER.cwid,
        role: "owner",
        action: "revoke",
      }),
    );
    expect(res.status).toBe(200);
  });

  // ── #728 Phase C — ED-locked gate (§ 2.2 #3 / § 5 MUST-7) ──────────────────

  it("Non-superuser revoke of an ED row → 403 ed_locked (no write)", async () => {
    // OWNER (non-superuser) is the default session; they own MED.
    mockUnitAdminFindUnique.mockResolvedValue({
      role: "curator",
      grantedBy: "ED-ETL",
      source: "ED:DA",
    });
    const res = await POST(
      post({
        entityType: "department",
        entityId: "MED",
        cwid: "ed0001",
        role: "curator",
        action: "revoke",
      }),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ ok: false, error: "ed_locked" });
    expect(mockTxUnitAdminDelete).not.toHaveBeenCalled();
    expect(mockTxUnitAdminUpsert).not.toHaveBeenCalled();
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("Non-superuser re-grant (role change) of an ED row → 403 ed_locked (no write)", async () => {
    mockUnitAdminFindUnique.mockResolvedValue({
      role: "curator",
      grantedBy: "ED-ETL",
      source: "ED:IAMDELA",
    });
    const res = await POST(
      post({
        entityType: "department",
        entityId: "MED",
        cwid: "ed0001",
        role: "owner",
        action: "grant",
      }),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ ok: false, error: "ed_locked" });
    expect(mockTxUnitAdminUpsert).not.toHaveBeenCalled();
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("Superuser is ALSO blocked on an ED row → 403 ed_locked (read-only for everyone)", async () => {
    mockGetEditSession.mockResolvedValue(SUPERUSER);
    mockUnitAdminFindUnique.mockResolvedValue({
      role: "curator",
      grantedBy: "ED-ETL",
      source: "ED:DA",
    });
    const res = await POST(
      post({
        entityType: "department",
        entityId: "MED",
        cwid: "ed0001",
        role: "owner",
        action: "grant",
      }),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ ok: false, error: "ed_locked" });
    expect(mockTxUnitAdminUpsert).not.toHaveBeenCalled();
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("Non-ED (manual) row is unaffected by the gate (regression)", async () => {
    mockUnitAdminFindUnique.mockResolvedValue({
      role: "curator",
      grantedBy: "own001",
      source: "manual",
    });
    const res = await POST(
      post({
        entityType: "department",
        entityId: "MED",
        cwid: "man001",
        role: "owner",
        action: "grant",
      }),
    );
    expect(res.status).toBe(200);
    expect(mockTxUnitAdminUpsert).toHaveBeenCalledOnce();
  });

  it("Unit not found → 400 unit_not_found", async () => {
    mockDepartmentFindUnique.mockResolvedValue(null);
    const res = await POST(
      post({
        entityType: "department",
        entityId: "GHOST",
        cwid: "new001",
        role: "curator",
        action: "grant",
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, error: "unit_not_found" });
  });

  it("Invalid role → 400 invalid_role", async () => {
    const res = await POST(
      post({
        entityType: "department",
        entityId: "MED",
        cwid: "new001",
        role: "admin",
        action: "grant",
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, error: "invalid_role" });
  });

  // ── cores-as-org-units P2 — entityType "core" (flat, no cascade, no ED
  // source, no post-commit reflection) ────────────────────────────────────

  describe("entityType: core", () => {
    it("Core owner grants curator on the core", async () => {
      mockUnitAdminFindUnique
        .mockResolvedValueOnce({ role: "owner" }) // getCoreOwnerRole: actor's role on the core
        .mockResolvedValueOnce(null); // idempotency probe: no existing grant
      const res = await POST(
        post({
          entityType: "core",
          entityId: "2",
          cwid: "new001",
          role: "curator",
          action: "grant",
        }),
      );
      expect(res.status).toBe(200);
      expect(mockTxUnitAdminUpsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            entityType: "core",
            entityId: "2",
            cwid: "new001",
            role: "curator",
            grantedBy: "own001",
          }),
        }),
      );
      expect(mockExecuteRaw).toHaveBeenCalledOnce();
      // Cores have no public owner/curator list — nothing to revalidate.
      expect(mockReflectUnitChange).not.toHaveBeenCalled();
    });

    it("Curator on a core tries to grant → 403 authority_violation", async () => {
      mockUnitAdminFindUnique.mockResolvedValueOnce({ role: "curator" });
      const res = await POST(
        post({
          entityType: "core",
          entityId: "2",
          cwid: "new001",
          role: "curator",
          action: "grant",
        }),
      );
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ ok: false, error: "authority_violation" });
    });

    it("Non-admin on a core → 403 scope_violation", async () => {
      mockGetEditSession.mockResolvedValue(NONADMIN);
      mockUnitAdminFindUnique.mockResolvedValueOnce(null);
      const res = await POST(
        post({
          entityType: "core",
          entityId: "2",
          cwid: "new001",
          role: "curator",
          action: "grant",
        }),
      );
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ ok: false, error: "scope_violation" });
    });

    it("Superuser grants any role on a core", async () => {
      mockGetEditSession.mockResolvedValue(SUPERUSER);
      mockUnitAdminFindUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
      const res = await POST(
        post({
          entityType: "core",
          entityId: "2",
          cwid: "new001",
          role: "owner",
          action: "grant",
        }),
      );
      expect(res.status).toBe(200);
      expect(mockReflectUnitChange).not.toHaveBeenCalled();
    });

    // 2026-08-26 policy widening (decision #3) — canManageAccess/canGrant is
    // deliberately NOT kind-specific; a comms_steward grants on a core too,
    // with no unit_admin row of their own on that core.
    it("comms_steward grants a role on a core with no unit_admin row of their own", async () => {
      mockGetEditSession.mockResolvedValue(STEWARD);
      mockUnitAdminFindUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
      const res = await POST(
        post({
          entityType: "core",
          entityId: "2",
          cwid: "new001",
          role: "curator",
          action: "grant",
        }),
      );
      expect(res.status).toBe(200);
      expect(mockReflectUnitChange).not.toHaveBeenCalled();
    });

    it("Core not found → 400 unit_not_found", async () => {
      mockCoreFindUnique.mockResolvedValue(null);
      const res = await POST(
        post({
          entityType: "core",
          entityId: "GHOST",
          cwid: "new001",
          role: "curator",
          action: "grant",
        }),
      );
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ ok: false, error: "unit_not_found" });
    });

    it("Core revoke writes the delete + audit row (no reflectUnitChange)", async () => {
      mockUnitAdminFindUnique
        .mockResolvedValueOnce({ role: "owner" })
        .mockResolvedValueOnce({ role: "curator", grantedBy: "own001", source: "manual" });
      const res = await POST(
        post({
          entityType: "core",
          entityId: "2",
          cwid: "rev001",
          role: "curator",
          action: "revoke",
        }),
      );
      expect(res.status).toBe(200);
      expect(mockTxUnitAdminDelete).toHaveBeenCalledOnce();
      expect(mockExecuteRaw).toHaveBeenCalledOnce();
      expect(mockReflectUnitChange).not.toHaveBeenCalled();
    });

    it("A core row is never ED-locked, even if `source` started with 'ED:' (no ED source ever writes a core row in practice)", async () => {
      mockUnitAdminFindUnique
        .mockResolvedValueOnce({ role: "owner" })
        .mockResolvedValueOnce({ role: "curator", grantedBy: "ED-ETL", source: "ED:DA" });
      const res = await POST(
        post({
          entityType: "core",
          entityId: "2",
          cwid: "ed0001",
          role: "owner",
          action: "grant",
        }),
      );
      expect(res.status).toBe(200);
      expect(mockTxUnitAdminUpsert).toHaveBeenCalledOnce();
    });
  });

  // ── institution administrators — entityType "institution" (flat like a core;
  // existence = lib/institutions.ts, no table) ────────────────────────────

  describe("entityType: institution", () => {
    it("Superuser grants owner on a mapped institution code; no reflection", async () => {
      mockGetEditSession.mockResolvedValue(SUPERUSER);
      mockUnitAdminFindUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
      const res = await POST(
        post({
          entityType: "institution",
          entityId: "HMC",
          cwid: "mam001",
          role: "owner",
          action: "grant",
        }),
      );
      expect(res.status).toBe(200);
      expect(mockTxUnitAdminUpsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            entityType: "institution",
            entityId: "HMC",
            cwid: "mam001",
          }),
        }),
      );
      expect(mockCoreFindUnique).not.toHaveBeenCalled();
      expect(mockReflectUnitChange).not.toHaveBeenCalled();
    });

    it("Non-admin on an institution → 403 scope_violation", async () => {
      mockGetEditSession.mockResolvedValue(NONADMIN);
      mockUnitAdminFindUnique.mockResolvedValueOnce(null);
      const res = await POST(
        post({
          entityType: "institution",
          entityId: "HMC",
          cwid: "mam001",
          role: "curator",
          action: "grant",
        }),
      );
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ ok: false, error: "scope_violation" });
    });

    it("Unmapped institution code → 400 unit_not_found", async () => {
      mockGetEditSession.mockResolvedValue(SUPERUSER);
      const res = await POST(
        post({
          entityType: "institution",
          entityId: "WCMC",
          cwid: "mam001",
          role: "owner",
          action: "grant",
        }),
      );
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ ok: false, error: "unit_not_found" });
    });
  });
});

describe("/api/edit/grant — entityType: college", () => {
  const grant = (entityId: string, cwid = "mam001") =>
    post({ entityType: "college", entityId, cwid, role: "curator", action: "grant" });

  it("a superuser grants a college; no reflection", async () => {
    mockGetEditSession.mockResolvedValue(SUPERUSER);
    mockUnitAdminFindUnique.mockResolvedValue(null);
    expect((await POST(grant("CVM"))).status).toBe(200);
    expect(mockTxUnitAdminUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ entityType: "college", entityId: "CVM", cwid: "mam001" }),
      }),
    );
    expect(mockReflectUnitChange).not.toHaveBeenCalled();
  });

  it("a college Owner adds a WCM (CWID) person to their college", async () => {
    mockGetEditSession.mockResolvedValue(OWNER);
    mockUnitAdminFindUnique.mockResolvedValueOnce({ role: "owner" }).mockResolvedValue(null);
    expect((await POST(grant("CVM"))).status).toBe(200);
  });

  it("an Owner of another college is refused", async () => {
    mockGetEditSession.mockResolvedValue(OWNER);
    mockUnitAdminFindUnique.mockResolvedValue(null);
    const res = await POST(grant("EN"));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ ok: false, error: "scope_violation" });
  });

  it("a NetID college Owner adds a CWID holder, but never a NetID and never on another unit kind", async () => {
    vi.stubEnv("ITHACA_LOGIN", "on");
    const NETID_OWNER = { cwid: "ab12@cornell.edu", isSuperuser: false };
    mockGetEditSession.mockResolvedValue(NETID_OWNER);
    mockUnitAdminFindUnique.mockResolvedValueOnce({ role: "owner" }).mockResolvedValueOnce(null);
    expect((await POST(grant("CVM"))).status).toBe(200);
    expect((await POST(grant("CVM", "cd34@cornell.edu"))).status).toBe(403);
    const res = await POST(post({ entityType: "center", entityId: "MEYER", cwid: "mam001", role: "curator", action: "grant" }));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "partner_readonly" });
  });

  it("only a college that folds to itself: SC Johnson is JCB, never GM, AEM or SHA; never NONE", async () => {
    mockGetEditSession.mockResolvedValue(SUPERUSER);
    for (const code of ["SHA", "AEM", "GM", "NONE", "WCMC"]) {
      const res = await POST(grant(code));
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ ok: false, error: "unit_not_found" });
    }
    expect(mockTxUnitAdminUpsert).not.toHaveBeenCalled();
  });
});

describe("/api/edit/grant — Cornell Ithaca NetID grantee (login step 4)", () => {
  const EPPN = "zq99@cornell.edu";
  const base = { entityType: "center", entityId: "MEYER", cwid: EPPN, role: "curator", action: "grant" };
  beforeEach(() => {
    vi.stubEnv("ITHACA_LOGIN", "on");
    mockGetEditSession.mockResolvedValue(SUPERUSER);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("a superuser grants a center curator, storing the directory name", async () => {
    const res = await POST(post({ ...base, name: "Zed Quill" }));
    expect(res.status).toBe(200);
    expect(mockTxUnitAdminUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ cwid: EPPN, role: "curator", granteeName: "Zed Quill" }),
      }),
    );
  });

  it("a comms steward may too", async () => {
    mockGetEditSession.mockResolvedValue(STEWARD);
    expect((await POST(post(base))).status).toBe(200);
  });

  it("any role on any unit, as for a CWID", async () => {
    expect((await POST(post({ ...base, role: "owner" }))).status).toBe(200);
    expect((await POST(post({ ...base, entityType: "department", entityId: "MED", role: "owner" }))).status).toBe(200);
    expect(mockTxUnitAdminUpsert).toHaveBeenLastCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ entityType: "department", entityId: "MED", cwid: EPPN, role: "owner" }),
      }),
    );
  });

  it("on units that list learners too (Paul, 2026-12-16): institutions, student programs, colleges", async () => {
    mockUnitAdminFindUnique.mockResolvedValue(null);
    expect((await POST(post({ ...base, entityType: "institution", entityId: "HMC" }))).status).toBe(200);
    mockDepartmentFindUnique.mockResolvedValue({ code: "MDP", slug: "md-phd", name: "MD-PhD Program" });
    expect((await POST(post({ ...base, entityType: "department", entityId: "MDP" }))).status).toBe(200);
    expect((await POST(post({ ...base, entityType: "college", entityId: "CVM" }))).status).toBe(200);
    expect(mockTxUnitAdminUpsert).toHaveBeenLastCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ entityType: "college", entityId: "CVM", cwid: EPPN }),
      }),
    );
  });

  it("a college owner who is not a superuser or steward can't grant one", async () => {
    mockGetEditSession.mockResolvedValue(OWNER);
    mockUnitAdminFindUnique.mockResolvedValue({ role: "owner" });
    expect((await POST(post({ ...base, entityType: "college", entityId: "CVM" }))).status).toBe(403);
    expect(mockTxUnitAdminUpsert).not.toHaveBeenCalled();
  });

  it("a center owner who is not a superuser or steward can't grant one", async () => {
    mockGetEditSession.mockResolvedValue(OWNER);
    mockUnitAdminFindMany.mockResolvedValue([{ entityType: "center", entityId: "MEYER", role: "owner" }]);
    expect((await POST(post(base))).status).toBe(403);
    expect(mockTxUnitAdminUpsert).not.toHaveBeenCalled();
  });

  it("with ITHACA_LOGIN off a new grant is refused but a revoke still lands", async () => {
    vi.stubEnv("ITHACA_LOGIN", "off");
    expect((await POST(post(base))).status).toBe(400);
    mockUnitAdminFindUnique.mockResolvedValue({ role: "curator", grantedBy: "sup001", source: "manual" });
    expect((await POST(post({ ...base, action: "revoke" }))).status).toBe(200);
    expect(mockTxUnitAdminDelete).toHaveBeenCalled();
  });

  it("refuses other domains", async () => {
    expect((await POST(post({ ...base, cwid: "zq99@nyp.org" }))).status).toBe(400);
  });
});
