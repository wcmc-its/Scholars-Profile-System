/** `unit=college:CODE`: the Cornell college filter (plan 2026-12-16, Step 1). */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));

import { asksForIthaca, loadDataQualityFacets } from "@/lib/api/data-quality";
import { collegeCodesFor, cornellCollegeName, foldCollege, isGrantableCollege } from "@/lib/institutions";
import { orcidCoverageHrefFromQueue, unitInScope } from "@/lib/edit/orcid-coverage";
import { parseOrcidQueueFilter } from "@/lib/edit/orcid-queue";
import { personFilterSql, personFilterWhere } from "@/lib/edit/person-filter";
import { isUnitScopeKey } from "@/lib/edit/report-access";

describe("college units in the shared filter", () => {
  it("SC Johnson also matches Dyson and the Hotel School; colleges add together", () => {
    expect(collegeCodesFor(["JCB", "CVM", "NONE"])).toEqual(["JCB", "GM", "AEM", "SHA", "CVM"]);
    expect(
      personFilterWhere({ types: [], unitValues: ["college:JCB", "college:CVM"] }, []).unit,
    ).toEqual({
      OR: [{ collegeCode: { in: ["JCB", "GM", "AEM", "SHA", "CVM"] } }],
    });
  });

  it("No college on file is the Cornell Ithaca people with none", () => {
    expect(personFilterWhere({ types: [], unitValues: ["college:NONE"] }, []).unit).toEqual({
      OR: [{ campus: "ithaca", collegeCode: null }],
    });
    const sql = personFilterSql(
      { types: [], unitValues: ["college:JCB", "college:NONE"] },
      { scholar: "s" },
    );
    expect(sql.sql.replace(/\s+/g, " ").trim()).toBe(
      "AND (s.college_code IN (?,?,?,?) OR (s.campus = 'ithaca' AND s.college_code IS NULL))",
    );
    expect(sql.values).toEqual(["JCB", "GM", "AEM", "SHA"]);
  });

  it("Other Cornell units is every code that is not a college, never the people with none", () => {
    const colleges = ["CALS", "CAS", "EN", "CVM", "CHE", "ILR", "AAP", "BCIS", "JCB", "SHA", "AEM", "BPP", "LAW", "TECH", "GM"];
    expect(personFilterWhere({ types: [], unitValues: ["college:OTHER"] }, []).unit).toEqual({
      OR: [{ campus: "ithaca", collegeCode: { notIn: colleges } }],
    });
    const sql = personFilterSql({ types: [], unitValues: ["college:OTHER"] }, { scholar: "s" });
    expect(sql.sql.replace(/\s+/g, " ").trim()).toBe(
      `AND ((s.campus = 'ithaca' AND s.college_code NOT IN (${colleges.map(() => "?").join(",")})))`,
    );
    expect(sql.values).toEqual(colleges);
    // The in-memory fold agrees with both: each college code stays, an office does not.
    expect(colleges.map(foldCollege)).not.toContain("OTHER");
    expect(["LIBR", "RSRCH", "SCLCL"].map(foldCollege)).toEqual(["OTHER", "OTHER", "OTHER"]);
    expect(cornellCollegeName("OTHER")).toBe("Other Cornell units");
    expect(isGrantableCollege("OTHER")).toBe(false);
  });

  it("a college ORs with departments, as the other units do", () => {
    expect(
      personFilterWhere({ types: [], unitValues: ["dept:N1", "college:CVM"] }, []).unit,
    ).toEqual({
      OR: [{ deptCode: { in: ["N1"] } }, { collegeCode: { in: ["CVM"] } }],
    });
  });

  it("a college admits the Cornell Ithaca rows", () => {
    expect(asksForIthaca({ all: true }, ["college:CVM"])).toBe(true);
    expect(asksForIthaca({ all: true }, ["dept:N1"])).toBe(false);
  });

  it("in scope for a Cornell University administrator only, until per-college access", () => {
    const scope = {
      all: false as const,
      unitCodes: ["CVM"],
      centerCodes: [],
      institutionCodes: [],
    };
    expect(unitInScope("college:CVM", scope)).toBe(false);
    expect(unitInScope("college:CVM", { ...scope, institutionCodes: ["Cornell"] })).toBe(true);
  });

  it("never a Mentored publications scope (a list of student names)", () => {
    expect(isUnitScopeKey("college:CVM")).toBe(false);
    expect(isUnitScopeKey("dept:N1")).toBe(true);
  });

  it("the queue's coverage link keeps a college picked on the Cornell Ithaca campus", () => {
    const href = orcidCoverageHrefFromQueue(
      { types: [], units: ["college:JCB"], campuses: ["ithaca"] },
      { all: true },
    );
    expect(href).toContain("unit=college%3AJCB");
    expect(href).not.toContain("campus=");
  });

  it("the ORCID queue keeps a college from the URL", () => {
    expect(parseOrcidQueueFilter({ unit: ["college:CVM", "dept:N1"] }).units).toEqual([
      "college:CVM",
      "dept:N1",
    ]);
  });
});

describe("loadDataQualityFacets colleges", () => {
  it("colleges, Dyson and the Hotel School under SC Johnson, then Other Cornell units, then No college on file", async () => {
    const groupBy = vi.fn(async (args: { by: string[] }) =>
      args.by[0] === "collegeCode"
        ? [
            { collegeCode: "JCB", _count: { _all: 5 } },
            { collegeCode: "AEM", _count: { _all: 4 } },
            { collegeCode: "SHA", _count: { _all: 3 } },
            { collegeCode: "GM", _count: { _all: 6 } },
            { collegeCode: "CVM", _count: { _all: 10 } },
            { collegeCode: "LIBR", _count: { _all: 7 } },
            { collegeCode: "RSRCH", _count: { _all: 20 } },
            { collegeCode: null, _count: { _all: 2 } },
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
    const f = await loadDataQualityFacets(client as never);
    expect(f.colleges).toEqual([
      { value: "college:JCB", label: "Johnson College of Business", count: 18 },
      { value: "college:CVM", label: "College of Veterinary Medicine", count: 10 },
      { value: "college:OTHER", label: "Other Cornell units", count: 27 },
      { value: "college:NONE", label: "No college on file", count: 2 },
    ]);
  });
});
