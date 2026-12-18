/**
 * Person type options add up to the page total, in every campus view (Paul, 12-18:
 * 19,415 options against a 10,102 total). The facet load and the fold read one fixture.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));

import { typeOptions } from "@/app/edit/orcid-coverage/filter-bar";
import { loadDataQualityFacets } from "@/lib/api/data-quality";
import { buildOrcidCoverage, parseOrcidCoverageParams, type ScholarRow } from "@/lib/edit/orcid-coverage";

type Row = { cwid: string; roleCategory: string; campus: string; status: string };
const rows: Row[] = [
  ...["full_time_faculty", "full_time_faculty", "instructor", "lecturer", "postdoc", "affiliated_faculty"].map(
    (roleCategory, i) => ({ cwid: `w${i}`, roleCategory, campus: "wcm", status: "active" }),
  ),
  { cwid: "w9", roleCategory: "full_time_faculty", campus: "wcm", status: "inactive" },
  ...["ithaca_faculty", "ithaca_faculty", "ithaca_postdoc", "ithaca_student_grad"].map((roleCategory, i) => ({
    cwid: `c${i}`,
    roleCategory,
    campus: "ithaca",
    status: "external",
  })),
];
const withIthaca = (r: Row) => r.status === "active" || (r.campus === "ithaca" && r.status === "external");

/** Answers the person-type groupBy the way MySQL would for the two `roleBase` wheres. */
function facetClient() {
  const groupBy = vi.fn(async (a: { by: string[]; where: unknown }) => {
    if (a.by[0] !== "roleCategory") return [];
    const ithaca = JSON.stringify(a.where).includes('"ithaca"');
    const n = new Map<string, number>();
    for (const r of rows.filter(ithaca ? withIthaca : (x) => x.status === "active"))
      n.set(r.roleCategory, (n.get(r.roleCategory) ?? 0) + 1);
    return [...n].map(([roleCategory, c]) => ({ roleCategory, _count: { _all: c } }));
  });
  const empty = { findMany: vi.fn(async () => []) };
  return {
    department: empty,
    division: empty,
    center: empty,
    scholar: { groupBy, count: vi.fn(async () => 0) },
    centerMembership: { groupBy: vi.fn(async () => []) },
  } as never;
}

const scholar = (r: Row): ScholarRow => ({
  cwid: r.cwid,
  // `loadOrcidCoverage` folds rank types right after its read.
  roleCategory: r.roleCategory === "instructor" || r.roleCategory === "lecturer" ? "full_time_faculty" : r.roleCategory,
  primaryDepartment: "D",
  orcid: null,
  orcidConfirmedAt: null,
  campus: r.campus,
});

describe("Person type options add up to the total", () => {
  it.each([
    ["wcm", undefined, (r: Row) => r.status === "active", null],
    ["ithaca", "ithaca", (r: Row) => r.campus === "ithaca", "college"],
    ["both", "all", withIthaca, null],
  ] as const)("%s", async (_, campus, picks, lens) => {
    // The page's facet call (`app/edit/orcid-coverage/page.tsx`).
    const facets = await loadDataQualityFacets(facetClient(), {
      ithacaRoles: campus !== undefined,
      foldRankTypes: true,
    });
    const params = parseOrcidCoverageParams({ type: "any", ...(campus ? { campus } : {}) });
    const data = buildOrcidCoverage(
      rows.filter(picks).map(scholar),
      [],
      [],
      params,
      null,
      [],
      [],
      null,
      null,
      lens ? { kind: lens, keyOf: new Map(), suggestions: new Set() } : null,
    );
    const options = typeOptions(facets.roleCategories, campus);
    const sum = options.reduce((t, o) => t + o.count, 0);
    expect(sum).toBe(data.selected.people);
    expect(sum).toBe(data.byRole.reduce((t, r) => t + r.people, 0));
    expect(new Set(options.map((o) => o.value)).size).toBe(options.length);
  });
});
