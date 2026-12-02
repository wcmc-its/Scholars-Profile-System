/**
 * Student-program units (lib/non-academic-units.ts): an enrolled doctoral
 * student in one resolves to its Department + program Division, for access
 * control only; nobody else does, and no one gets it as `primaryDepartment`.
 *
 * Pure-logic test. The ED ETL's `main()` is guarded by `!process.env.VITEST`,
 * so importing it here runs no sync.
 */
import { describe, expect, it } from "vitest";

import { primaryDepartmentDisplayFor, resolveStudentProgramUnit } from "@/etl/ed/index";
import type { EdFacultyEntry } from "@/lib/sources/ldap";

/** A PhD student under ou=students in the MD-PhD Program, overridable. */
function entry(over: Partial<EdFacultyEntry> = {}): EdFacultyEntry {
  return {
    ou: "students",
    degreeCode: "PHD",
    primaryPersonTypeCode: null,
    personTypeCodes: [],
    deptCode: "N9000",
    orgUnit: "MD-PhD Program",
    level2Code: "S9001",
    level2Name: "MD-PhD Neuroscience",
    ...over,
  } as unknown as EdFacultyEntry;
}

describe("resolveStudentProgramUnit", () => {
  it("gives a program student the program's dept and division codes", () => {
    expect(resolveStudentProgramUnit(entry())).toEqual({
      deptCode: "N9000",
      deptName: "MD-PhD Program",
      divCode: "S9001",
      divName: "MD-PhD Neuroscience",
    });
  });

  it("gives no division for the catch-all 'Students' level2, or a missing one", () => {
    const expected = { deptCode: "N9000", deptName: "MD-PhD Program", divCode: null, divName: null };
    expect(resolveStudentProgramUnit(entry({ level2Name: "Students" }))).toEqual(expected);
    expect(resolveStudentProgramUnit(entry({ level2Name: "Non-Degree Seeking" }))).toEqual(expected);
    expect(resolveStudentProgramUnit(entry({ level2Code: null, level2Name: null }))).toEqual(expected);
  });

  it("returns null for faculty or staff in the same level1 unit", () => {
    expect(
      resolveStudentProgramUnit(
        entry({ ou: "people", degreeCode: null, primaryPersonTypeCode: "employee-faculty-new-york-fulltime" }),
      ),
    ).toBeNull();
  });

  it("returns null for a student of a unit that is not a student-program unit", () => {
    expect(resolveStudentProgramUnit(entry({ orgUnit: "Medicine" }))).toBeNull();
  });

  it("covers MD students under their own program unit", () => {
    expect(
      resolveStudentProgramUnit(
        entry({ degreeCode: "MD", orgUnit: "Medical Education", level2Name: "Doctor of Medicine" }),
      ),
    ).toEqual({
      deptCode: "N9000",
      deptName: "Medical Education",
      divCode: "S9001",
      divName: "Doctor of Medicine",
    });
  });

  it("returns null for a student who is neither PhD nor MD", () => {
    expect(resolveStudentProgramUnit(entry({ degreeCode: "MS", orgUnit: "Graduate School" }))).toBeNull();
  });
});

describe("primaryDepartmentDisplayFor", () => {
  it("is null for a non-academic unit and the name otherwise", () => {
    expect(primaryDepartmentDisplayFor("MD-PhD Program")).toBeNull();
    expect(primaryDepartmentDisplayFor("Medicine")).toBe("Medicine");
    expect(primaryDepartmentDisplayFor(null)).toBeNull();
  });
});
