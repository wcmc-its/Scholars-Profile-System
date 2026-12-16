/** Person-type facet: Cornell Ithaca types only on the pages that opt in (ORCID queue / coverage). */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));

import { loadDataQualityFacets } from "@/lib/api/data-quality";

function fakeClient() {
  const groupBy = vi.fn(async (args: { by: string[]; where: unknown }) =>
    args.by[0] === "roleCategory"
      ? [
          { roleCategory: "full_time_faculty", _count: { _all: 3 } },
          { roleCategory: "ithaca_faculty", _count: { _all: 2 } },
        ]
      : [],
  );
  const empty = { findMany: vi.fn(async () => []) };
  const client = {
    department: empty,
    division: empty,
    center: empty,
    scholar: { groupBy, count: vi.fn(async () => 0) },
    centerMembership: { groupBy: vi.fn(async () => []) },
  };
  return { client: client as never, groupBy };
}

const roleWhere = (groupBy: ReturnType<typeof fakeClient>["groupBy"]) =>
  groupBy.mock.calls.find(([a]) => a.by[0] === "roleCategory")![0].where;

describe("loadDataQualityFacets person types", () => {
  it("counts active scholars only by default (Profiles, reports, COI)", async () => {
    const { client, groupBy } = fakeClient();
    await loadDataQualityFacets(client);
    expect(roleWhere(groupBy)).toEqual({ deletedAt: null, status: "active" });
  });

  it("with ithacaRoles, also counts Cornell Ithaca rows and labels their types", async () => {
    const { client, groupBy } = fakeClient();
    const f = await loadDataQualityFacets(client, { ithacaRoles: true });
    expect(roleWhere(groupBy)).toEqual({
      deletedAt: null,
      OR: [{ status: "active" }, { campus: "ithaca", status: "external" }],
    });
    expect(f.roleCategories.map((o) => o.label)).toEqual([
      "Full-time faculty",
      "Cornell Ithaca faculty",
    ]);
  });
});

// Disjunctive counts (Paul, 12-15): Anesthesiology must not show every
// full-time faculty member. Each group honors the others, never itself.
describe("loadDataQualityFacets selection", () => {
  const whereOf = (groupBy: ReturnType<typeof fakeClient>["groupBy"], by: string) =>
    groupBy.mock.calls.find(([a]) => a.by[0] === by)![0].where;

  function clientWithDivisions() {
    const f = fakeClient();
    const c = f.client as unknown as Record<string, unknown>;
    c.divisionMembership = { findMany: vi.fn(async () => []) };
    (c.scholar as Record<string, unknown>).findMany = vi.fn(async () => [{ cwid: "abc1001" }]);
    return f;
  }

  it("person types honor the unit selection, departments honor the type selection", async () => {
    const { client, groupBy } = clientWithDivisions();
    await loadDataQualityFacets(client, {
      selection: { types: ["full_time_faculty"], unitValues: ["dept:N1140"] },
    });
    const role = JSON.stringify(whereOf(groupBy, "roleCategory"));
    expect(role).toContain("N1140");
    expect(role).not.toContain("full_time_faculty");
    const dept = JSON.stringify(whereOf(groupBy, "deptCode"));
    expect(dept).toContain("full_time_faculty");
    expect(dept).not.toContain("N1140");
  });

  it("`any` is no type selection", async () => {
    const { client, groupBy } = clientWithDivisions();
    await loadDataQualityFacets(client, { selection: { types: ["any"], unitValues: [] } });
    expect(whereOf(groupBy, "deptCode")).toEqual({ deletedAt: null, status: "active" });
  });

  it("a separate institution group (reports 26 / 27) narrows units and is narrowed by them", async () => {
    const { client, groupBy } = clientWithDivisions();
    await loadDataQualityFacets(client, {
      selection: { types: [], unitValues: ["dept:N1140"], insts: ["WCMC"] },
    });
    expect(JSON.stringify(whereOf(groupBy, "deptCode"))).toContain("WCMC");
    expect(JSON.stringify(whereOf(groupBy, "primaryOrgCode"))).toContain("N1140");
  });

  // #4000: an `inst:` value in `unit` is the same AND'd group as `insts`
  // (Anesthesiology + WCM = Anesthesiology people at WCM).
  it("an inst: unit value is its own group: it narrows the units and they narrow it", async () => {
    const { client, groupBy } = clientWithDivisions();
    await loadDataQualityFacets(client, {
      selection: { types: [], unitValues: ["dept:N1140", "inst:WCMC"] },
    });
    const dept = JSON.stringify(whereOf(groupBy, "deptCode"));
    expect(dept).toContain("WCMC");
    expect(dept).not.toContain("N1140");
    const inst = JSON.stringify(whereOf(groupBy, "primaryOrgCode"));
    expect(inst).toContain("N1140");
    expect(inst).not.toContain("WCMC");
  });

  it("an option with no one under the other filters stays listed, at 0", async () => {
    const { client, groupBy } = clientWithDivisions();
    // Filtered query (has a where beyond the base) finds only full-time faculty.
    groupBy.mockImplementation(async (args: { by: string[]; where: unknown }) =>
      args.by[0] !== "roleCategory"
        ? []
        : JSON.stringify(args.where).includes("N1140")
          ? [{ roleCategory: "full_time_faculty", _count: { _all: 3 } }]
          : [
              { roleCategory: "full_time_faculty", _count: { _all: 9 } },
              { roleCategory: "doctoral_student", _count: { _all: 5 } },
            ],
    );
    const f = await loadDataQualityFacets(client, { selection: { unitValues: ["dept:N1140"] } });
    expect(f.roleCategories.map((o) => [o.value, o.count])).toEqual(
      expect.arrayContaining([
        ["full_time_faculty", 3],
        ["doctoral_student", 0],
      ]),
    );
    expect(f.ranks).toHaveLength(4);
  });
});
