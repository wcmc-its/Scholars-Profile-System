/**
 * Matcha per-person facts (Donor interest):
 *  - the display strings and filters (`lib/edit/matcha-person-facts.ts`);
 *  - the batched loader reads the profile's facts with the profile's rules, one query per table
 *    over every cwid (`lib/api/matcha-person-facts.ts`);
 *  - `POST /api/edit/matcha/facts`: dark unless `MATCHA` and `MATCHA_PURPOSES`, the Matcha gate,
 *    the body checked.
 * Mocks the DB. Names are invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

const { mockReadEditRequest, mockLogEditDenial, mockIsObserver, read } = vi.hoisted(() => ({
  mockReadEditRequest: vi.fn(),
  mockLogEditDenial: vi.fn(),
  mockIsObserver: vi.fn(),
  read: {
    scholar: { findMany: vi.fn() },
    orgUnitRoleAssignment: { findMany: vi.fn() },
    unitLeadershipRole: { findMany: vi.fn() },
    honor: { findMany: vi.fn() },
    department: { findMany: vi.fn() },
    division: { findMany: vi.fn() },
    center: { findMany: vi.fn() },
    centerProgram: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/db", () => ({ db: { read } }));
vi.mock("@/lib/edit/request", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/edit/request")>()),
  readEditRequest: mockReadEditRequest,
}));
vi.mock("@/lib/edit/authz", () => ({ logEditDenial: mockLogEditDenial }));
vi.mock("@/lib/auth/observer", () => ({ isObserver: mockIsObserver }));

import { POST } from "@/app/api/edit/matcha/facts/route";
import { loadMatchaPersonFacts } from "@/lib/api/matcha-person-facts";
import {
  MATCHA_FACT_FILTERS,
  hasLeadershipRole,
  honorFlag,
  honorText,
  leadershipFlag,
  type MatchaPersonFacts,
} from "@/lib/edit/matcha-person-facts";

const none: MatchaPersonFacts = {
  leadershipTitles: [],
  namedProfessorship: null,
  honors: [],
  seesPatients: false,
};

describe("person facts display", () => {
  it("writes an honor as name, body and year, without repeating the body", () => {
    expect(honorText({ name: "Member", organization: "Example Academy", year: 2021 })).toBe(
      "Member, Example Academy, 2021",
    );
    expect(
      honorText({ name: "Example Academy Medal", organization: "Example Academy", year: null }),
    ).toBe("Example Academy Medal");
  });

  it("flags the first leadership title, else a named professorship, and the newest honor", () => {
    const f: MatchaPersonFacts = {
      ...none,
      leadershipTitles: ["Chair, Department of Example", "Director, Example Center"],
      honors: [
        { name: "Fellow", organization: "Example Society", year: 2025 },
        { name: "Member", organization: "Example Academy", year: 2019 },
      ],
    };
    expect(leadershipFlag(f)).toBe("Chair, Department of Example");
    expect(honorFlag(f)).toBe("Fellow, Example Society, 2025 (+1 more)");
    expect(leadershipFlag({ ...none, namedProfessorship: "Jane Doe Professor of Example" })).toBe(
      "Named professorship",
    );
    expect(leadershipFlag(none)).toBeNull();
    expect(honorFlag(none)).toBeNull();
  });

  it("filters on a leadership role (named professorship included) and on seeing patients", () => {
    expect(hasLeadershipRole({ ...none, namedProfessorship: "X Professor" })).toBe(true);
    expect(MATCHA_FACT_FILTERS.leadership.test(none)).toBe(false);
    expect(MATCHA_FACT_FILTERS.patients.test({ ...none, seesPatients: true })).toBe(true);
    expect(MATCHA_FACT_FILTERS.leadership.label).toBe("Has a leadership role");
    expect(MATCHA_FACT_FILTERS.patients.label).toBe("Sees patients");
  });
});

function seed() {
  read.scholar.findMany.mockResolvedValue([
    {
      cwid: "aaa1001",
      primaryTitle: "Professor of Example Medicine",
      workingTitle: null,
      edPrimaryTitle: null,
      hasClinicalProfile: true,
    },
    {
      cwid: "bbb2002",
      primaryTitle: "Jane Doe Professor of Example Biology",
      workingTitle: null,
      edPrimaryTitle: null,
      hasClinicalProfile: false,
    },
  ]);
  read.orgUnitRoleAssignment.findMany.mockResolvedValue([
    {
      cwid: "aaa1001",
      entityType: "division",
      entityId: "DIV1",
      interim: false,
      role: { label: "Chief" },
    },
    {
      cwid: "aaa1001",
      entityType: "department",
      entityId: "DEP1",
      interim: true,
      role: { label: "Chair" },
    },
    {
      cwid: "aaa1001",
      entityType: "center",
      entityId: "GONE",
      interim: false,
      role: { label: "Director" },
    },
    {
      cwid: "aaa1001",
      entityType: "center_program",
      entityId: "CEN1:PRG1",
      interim: false,
      role: { label: "Leader" },
    },
  ]);
  read.unitLeadershipRole.findMany.mockResolvedValue([
    { cwid: "bbb2002", entityId: "DEP1", displayTitle: "Vice Chair for Research", tier: "vice" },
  ]);
  read.honor.findMany.mockResolvedValue([
    { cwid: "aaa1001", name: "Member", organization: "Example Academy", year: null },
    { cwid: "aaa1001", name: "Fellow", organization: "Example Society", year: 2024 },
  ]);
  read.department.findMany.mockResolvedValue([
    { code: "DEP1", name: "Example Medicine", officialName: "Department of Example Medicine" },
  ]);
  read.division.findMany.mockResolvedValue([{ code: "DIV1", name: "Example Cardiology" }]);
  read.center.findMany.mockResolvedValue([]);
  read.centerProgram.findMany.mockResolvedValue([
    {
      centerCode: "CEN1",
      code: "PRG1",
      label: "Example Program",
      center: { name: "Example Center", officialName: null },
    },
  ]);
}

describe("loadMatchaPersonFacts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seed();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("reads every cwid in one query per table, in the profile's order and rules", async () => {
    vi.stubEnv("UNIT_LEADERSHIP_ROLES", "on");
    const facts = await loadMatchaPersonFacts(["aaa1001", "bbb2002", "aaa1001"]);
    expect(read.scholar.findMany).toHaveBeenCalledOnce();
    expect(read.scholar.findMany.mock.calls[0][0].where).toEqual({
      cwid: { in: ["aaa1001", "bbb2002"] },
    });
    // Only published honors shown on the profile; only leadership roles that are titles.
    expect(read.honor.findMany.mock.calls[0][0].where).toMatchObject({
      status: "published",
      showOnProfile: true,
    });
    expect(read.orgUnitRoleAssignment.findMany.mock.calls[0][0].where.role).toEqual({
      roleGroup: "leadership",
      profileTitle: true,
    });

    const a = facts.get("aaa1001")!;
    // Department, division, (a vanished center gives no line), program.
    expect(a.leadershipTitles).toEqual([
      "Interim Chair, Department of Example Medicine",
      "Chief, Example Cardiology",
      "Leader, Example Program (Example Center)",
    ]);
    expect(a.namedProfessorship).toBeNull();
    expect(a.honors.map((h) => h.year)).toEqual([2024, null]);
    expect(a.seesPatients).toBe(true);

    const b = facts.get("bbb2002")!;
    expect(b.leadershipTitles).toEqual(["Vice Chair for Research, Department of Example Medicine"]);
    expect(b.namedProfessorship).toBe("Jane Doe Professor of Example Biology");
    expect(b.honors).toEqual([]);
    expect(b.seesPatients).toBe(false);
  });

  it("leaves Vice Chairs out while their flag is off, and reads nothing for no cwids", async () => {
    vi.stubEnv("UNIT_LEADERSHIP_ROLES", "off");
    const facts = await loadMatchaPersonFacts(["bbb2002"]);
    expect(read.unitLeadershipRole.findMany).not.toHaveBeenCalled();
    expect(facts.get("bbb2002")!.leadershipTitles).toEqual([]);
    vi.clearAllMocks();
    expect((await loadMatchaPersonFacts([])).size).toBe(0);
    expect(read.scholar.findMany).not.toHaveBeenCalled();
  });
});

describe("POST /api/edit/matcha/facts", () => {
  const dev = { cwid: "dev1", isSuperuser: false, isDeveloper: true };
  function req(session: Record<string, unknown>, body: unknown) {
    mockReadEditRequest.mockResolvedValue({
      ok: true,
      ctx: { session, effective: session, realCwid: session.cwid, impersonatedCwid: null, body },
    });
    return {} as NextRequest;
  }
  beforeEach(() => {
    vi.clearAllMocks();
    seed();
    vi.stubEnv("MATCHA", "on");
    vi.stubEnv("MATCHA_PURPOSES", "on");
    mockIsObserver.mockResolvedValue(false);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("404s unless Matcha and purposes are both on", async () => {
    vi.stubEnv("MATCHA_PURPOSES", "off");
    expect((await POST(req(dev, { cwids: ["aaa1001"] }))).status).toBe(404);
    vi.stubEnv("MATCHA_PURPOSES", "on");
    vi.stubEnv("MATCHA", "off");
    expect((await POST(req(dev, { cwids: ["aaa1001"] }))).status).toBe(404);
  });

  it("refuses a sign-in outside Matcha, and logs it", async () => {
    const res = await POST(req({ cwid: "u1", isSuperuser: false }, { cwids: ["aaa1001"] }));
    expect(res.status).toBe(403);
    expect(mockLogEditDenial).toHaveBeenCalledOnce();
  });

  it("admits Communications and the observer", async () => {
    const comms = { cwid: "com1", isSuperuser: false, isCommunications: true };
    expect((await POST(req(comms, { cwids: ["aaa1001"] }))).status).toBe(200);
    mockIsObserver.mockResolvedValue(true);
    expect((await POST(req({ cwid: "obs1", isSuperuser: false }, { cwids: [] }))).status).toBe(200);
  });

  it("checks the body", async () => {
    expect((await POST(req(dev, { cwids: "aaa1001" }))).status).toBe(400);
    expect((await POST(req(dev, { cwids: [""] }))).status).toBe(400);
    expect((await POST(req(dev, { cwids: Array(2001).fill("aaa1001") }))).status).toBe(400);
  });

  it("returns the facts by cwid", async () => {
    const res = await POST(req(dev, { cwids: ["aaa1001", "bbb2002"] }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { facts: Record<string, MatchaPersonFacts> };
    expect(Object.keys(body.facts).sort()).toEqual(["aaa1001", "bbb2002"]);
    expect(body.facts.aaa1001.seesPatients).toBe(true);
  });
});
