/**
 * The Profiles roster's person facets as a report rail lists them: Person
 * type, Department / division, Centers and Institution, each a
 * `RailChecklist` with a count of active people per option. Report 9's rules
 * (reports redesign, 2026-09-24), shared with report 27's panel (2026-11-29):
 *   - departments in the facet's order, then every division by count;
 *   - a memberless center can only return zero, so it is hidden unless
 *     already selected;
 *   - a selected value no option carries (renamed, retired, hand-typed, or
 *     outside the viewer's units) still lists in its group, ticked, with a
 *     count of 0, so the next submit keeps it and it can be unticked. Centers
 *     and institutions by prefix; any other unit under departments.
 *
 * Server-safe: no React, nothing from `@/lib/db`.
 */
import type { RailChecklistOption } from "@/components/edit/reports/rail-checklist";
import type { DataQualityFacets } from "@/lib/api/data-quality";

/** A section's current value: "Any" (or `all`), up to two labels, else "N selected". */
export function summarize(labels: string[], all = "Any"): string {
  if (labels.length === 0) return all;
  return labels.length <= 2 ? labels.join(", ") : `${labels.length} selected`;
}

export type PersonFacetOptions = {
  types: RailChecklistOption[];
  /** Departments, then divisions (`unit=dept:…`, `unit=div:…`). */
  units: RailChecklistOption[];
  centers: RailChecklistOption[];
  /** `inst:CODE` values. */
  institutions: RailChecklistOption[];
};

export function personFacetOptions(
  facets: DataQualityFacets,
  selected: { types: readonly string[]; units: readonly string[] },
  labels: ReadonlyMap<string, string>,
  {
    allowed = () => true,
    typeLabel = (t) => t,
  }: {
    /** A unit the viewer may filter by (report 27's unit administrators get
     *  only theirs; a department's divisions ride along). Default: every one. */
    allowed?: (unit: string) => boolean;
    /** The label of a selected person type no active scholar holds. */
    typeLabel?: (type: string) => string;
  } = {},
): PersonFacetOptions {
  const departments = facets.departments.filter((d) => allowed(d.value));
  const divisions = facets.departments
    .flatMap((d) => d.divisions.filter((v) => allowed(d.value) || allowed(v.value)))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  const centers = facets.centers.filter(
    (c) => allowed(c.value) && (c.count > 0 || selected.units.includes(c.value)),
  );
  const institutions = facets.institutions.filter((i) => allowed(i.value));
  const known = new Set(
    [...departments, ...divisions, ...centers, ...institutions].map((o) => o.value),
  );
  const groupOf = (u: string) =>
    u.startsWith("center:") ? "center" : u.startsWith("inst:") ? "inst" : "dept";
  // Deduped: a hand-typed `unit=X&unit=X` must render one checkbox, not two.
  const unknownUnits = (group: string): RailChecklistOption[] =>
    [...new Set(selected.units)]
      .filter((u) => !known.has(u) && groupOf(u) === group)
      .map((u) => ({ value: u, label: labels.get(u) ?? u, count: 0 }));
  return {
    // A selected person type no active scholar holds still lists, so it can be unticked.
    types: [
      ...facets.roleCategories,
      ...selected.types
        .filter((t) => !facets.roleCategories.some((o) => o.value === t))
        .map((t) => ({ value: t, label: typeLabel(t), count: 0 })),
    ],
    units: [
      ...departments.map(({ value, label, count }) => ({ value, label, count })),
      ...divisions,
      ...unknownUnits("dept"),
    ],
    centers: [...centers, ...unknownUnits("center")],
    institutions: [...institutions, ...unknownUnits("inst")],
  };
}
