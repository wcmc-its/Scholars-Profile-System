/** Who gets the unit view of Funding Opportunities, and whose people they see. */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({ t: {} as Record<string, Record<string, unknown>[]>, members: vi.fn() }));
vi.mock("@/lib/api/data-quality", () => ({ loadScopeMemberCwids: (...a: unknown[]) => h.members(...a) }));
vi.mock("@/lib/db", () => {
  const ok = (row: Row, where: Row = {}): boolean =>
    Object.entries(where).every(([k, v]) => {
      if (k === "OR") return (v as Row[]).some((w) => ok(row, w));
      if (k === "role") return row.group === (v as Row).roleGroup;
      if (v && typeof v === "object" && "in" in v) return (v as { in: unknown[] }).in.includes(row[k]);
      return row[k] === v;
    });
  const table = (name: string) => ({
    findMany: async ({ where }: { where?: Row } = {}) => (h.t[name] ?? []).filter((r) => ok(r, where)),
    findFirst: async ({ where }: { where?: Row } = {}) => (h.t[name] ?? []).find((r) => ok(r, where)) ?? null,
  });
  return { db: { read: new Proxy({}, { get: (_, k: string) => table(k) }) } };
});

import { db } from "@/lib/db";
import { canViewDashboard } from "@/lib/edit/dashboard-access";
import { loadFundingScope } from "@/lib/funding/unit-scope";

const who = (cwid: string) => ({ cwid, isSuperuser: false, isCommsSteward: false });
const lead = (entityType: string, entityId: string, cwid: string, roleKey: string) => ({
  entityType, entityId, cwid, roleKey, group: "leadership",
});

beforeEach(() => {
  h.t = {
    opportunityMatch: [{ cwid: "x" }],
    unitAdmin: [
      { cwid: "divadmin", entityType: "division", entityId: "D1" },
      { cwid: "coreadmin", entityType: "core", entityId: "C9" },
      { cwid: "qataradmin", entityType: "institution", entityId: "WCMC-Q" },
    ],
    orgUnitRoleAssignment: [
      lead("department", "MED", "chair", "chair"),
      lead("division", "D2", "chief", "chief"),
      lead("center", "CTR", "director", "director"),
      lead("center", "CTR", "codirector", "co_director"),
      lead("center", "CTR", "associate", "associate_director"),
      lead("center_program", "CTR:P1", "program", "leader"),
    ],
    department: [{ code: "MED", name: "Medicine" }],
    division: [
      { code: "D1", name: "Cardiology", deptCode: "MED" },
      { code: "D2", name: "Allergy", deptCode: "MED" },
      { code: "D3", name: "Elsewhere", deptCode: "PED" },
    ],
    center: [{ code: "CTR", name: "A Center" }],
  };
  h.members.mockImplementation(async (s: { unitCodes: string[]; centerCodes: string[]; institutionCodes: string[] }) =>
    [...s.unitCodes, ...s.centerCodes, ...s.institutionCodes].map((c) => `in ${c}`),
  );
});
const scope = (cwid: string) => loadFundingScope(cwid, db.read);

describe("who gets in", () => {
  it.each(["divadmin", "chair", "chief", "director", "codirector", "associate", "program", "qataradmin"])("%s", async (cwid) => {
    expect(await canViewDashboard(who(cwid), "funding")).toBe(true);
  });
  it.each(["coreadmin", "nobody"])("not %s", async (cwid) => {
    expect(await canViewDashboard(who(cwid), "funding")).toBe(false);
  });
  it("leading a unit opens nothing else", async () => {
    for (const d of ["activity", "orcid-coverage", "usage"] as const)
      expect(await canViewDashboard(who("chair"), d)).toBe(false);
  });
  it("nobody, while no grant has been compared with the faculty", async () => {
    h.t.opportunityMatch = [];
    expect(await canViewDashboard(who("chair"), "funding")).toBe(false);
    expect(await scope("chair")).toEqual([]);
  });
});

describe("whose people", () => {
  it("a department includes its own divisions and no other", async () => {
    expect(await scope("chair")).toEqual([{ name: "Medicine", cwids: ["in MED", "in D1", "in D2"] }]);
  });
  it("a division or a center is only itself", async () => {
    expect(await scope("divadmin")).toEqual([{ name: "Cardiology", cwids: ["in D1"] }]);
    expect(await scope("director")).toEqual([{ name: "A Center", cwids: ["in CTR"] }]);
  });
  it("a center's associate directors and program leaders see the whole center, once", async () => {
    for (const cwid of ["associate", "program"])
      expect(await scope(cwid)).toEqual([{ name: "A Center", cwids: ["in CTR"] }]);
  });
  it("an institution is the people whose primary organization it is", async () => {
    expect((await scope("qataradmin")).map((s) => s.cwids)).toEqual([["in WCMC-Q"]]);
  });
  it("someone who runs no unit gets nobody, and members are not looked up", async () => {
    expect(await scope("nobody")).toEqual([]);
    expect(h.members).not.toHaveBeenCalled();
  });
  it("a unit that no longer exists is left out", async () => {
    h.t.division = [];
    expect(await scope("divadmin")).toEqual([]);
  });
});
