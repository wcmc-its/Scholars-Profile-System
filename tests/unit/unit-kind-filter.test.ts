import { describe, expect, it } from "vitest";

import type { ManageableUnit, ManageableUnits } from "@/lib/edit/manageable-units";
import {
  filterManageableUnitsByKind,
  parseUnitKindParam,
  unitSectionKind,
} from "@/lib/edit/unit-kind-filter";

const unit = (kind: "department" | "division", code: string, educational = false): ManageableUnit => ({
  kind,
  code,
  name: code,
  role: "curator",
  href: `/edit/${kind}/${code}`,
  ...(educational ? { educational: true } : {}),
});

const units: ManageableUnits = {
  departments: [unit("department", "D1"), unit("department", "P1", true)],
  divisions: [unit("division", "V1"), unit("division", "P1A", true)],
  centers: [],
  cores: [],
  institutions: [],
  colleges: [],
  total: 4,
};

describe("educational programs as their own section", () => {
  it("sections an educational unit as a program, whatever its storage kind", () => {
    expect(unitSectionKind(unit("department", "P1", true))).toBe("program");
    expect(unitSectionKind(unit("division", "P1A", true))).toBe("program");
    expect(unitSectionKind(unit("department", "D1"))).toBe("department");
  });

  it("accepts ?kind=program and rejects unknown values", () => {
    expect(parseUnitKindParam("program")).toBe("program");
    expect(parseUnitKindParam("faculty")).toBeNull();
  });

  it("keeps programs out of the department and division filters", () => {
    const programs = filterManageableUnitsByKind(units, "program");
    expect([...programs.departments, ...programs.divisions].map((u) => u.code)).toEqual(["P1", "P1A"]);
    expect(programs.total).toBe(2);
    expect(filterManageableUnitsByKind(units, "department").departments.map((u) => u.code)).toEqual(["D1"]);
    expect(filterManageableUnitsByKind(units, "division").divisions.map((u) => u.code)).toEqual(["V1"]);
  });
});
