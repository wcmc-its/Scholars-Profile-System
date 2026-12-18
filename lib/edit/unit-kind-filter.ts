/**
 * `/edit/units?kind=` — the unit editor breadcrumb's "{Kind plural}" crumb
 * (`EditShell`) links here to list only that kind. Pure (type-only imports),
 * so it is safe from both the page and client-bundled code.
 */
import type { ManageableUnits, UnitPageKind } from "@/lib/edit/manageable-units";

/** A list section: a unit page kind, or "program" — the educational programs
 *  (student program units), which are stored as departments and divisions but
 *  listed apart from them. */
export type UnitSectionKind = UnitPageKind | "program" | "institution" | "college";

const KINDS: ReadonlyArray<UnitSectionKind> = [
  "department",
  "division",
  "program",
  "center",
  "core",
  "institution",
  "college",
];

/** The section a unit is listed under. */
export function unitSectionKind<K extends string>(u: {
  kind: K;
  educational?: boolean;
}): K | "program" {
  return u.educational ? "program" : u.kind;
}

/** Lowercase plural for the "Showing centers" line. */
export const UNIT_KIND_PLURAL_LOWER: Record<UnitSectionKind, string> = {
  program: "educational programs",
  institution: "institutions",
  college: "colleges",
  department: "departments",
  division: "divisions",
  center: "centers",
  core: "cores",
};

/** A `?kind=` value → a unit page kind; anything else (absent, repeated,
 *  unknown) → null, i.e. no filter. */
export function parseUnitKindParam(value: string | string[] | undefined): UnitSectionKind | null {
  return typeof value === "string" && (KINDS as ReadonlyArray<string>).includes(value)
    ? (value as UnitSectionKind)
    : null;
}

/** The actor's grants narrowed to one kind (every other group emptied). */
export function filterManageableUnitsByKind(
  units: ManageableUnits,
  kind: UnitSectionKind,
): ManageableUnits {
  // An educational program stays in its storage group; only the section differs.
  const inSection = (u: ManageableUnits["departments"][number]) => unitSectionKind(u) === kind;
  const keep = {
    departments: units.departments.filter(inSection),
    divisions: units.divisions.filter(inSection),
    centers: kind === "center" ? units.centers : [],
    cores: kind === "core" ? units.cores : [],
    institutions: kind === "institution" ? units.institutions : [],
    colleges: kind === "college" ? units.colleges : [],
  };
  return {
    ...keep,
    total:
      keep.departments.length + keep.divisions.length + keep.centers.length + keep.cores.length + keep.institutions.length,
  };
}
