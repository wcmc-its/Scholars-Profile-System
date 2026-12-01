/**
 * `lib/api/coi-office-data-quality.ts` — the Data quality tab's classifiers,
 * grouping and paging, and the one read. Synthetic data only.
 */
import { describe, expect, it, vi } from "vitest";

import {
  buildDataQuality,
  isBlank,
  isExpertWitnessType,
  isPossibleLawFirmDisclosure,
  LAW_FIRM_HEURISTIC,
  loadCoiDataQuality,
  looksLikeLawFirm,
  toDataQualityRow,
  type CoiDataQualityRow,
} from "@/lib/api/coi-office-data-quality";
import {
  dataQualityHref,
  DEFAULT_DATA_QUALITY_PARAMS,
  parseCoiDataQualityParams,
} from "@/lib/edit/coi-office-params";

describe("looksLikeLawFirm", () => {
  it.each([
    "Example & Sample LLP",
    "Example Sample PLLC",
    "Example Sample, P.C.",
    "Example Law Group",
    "The Law Offices of Pat Example",
    "Example Legal Services",
    "Example Attorneys at Law",
    "Pat Example, Esq.",
    "example sample llp",
    "Example &amp; Sample LLP ",
  ])("flags %s", (entity) => {
    expect(looksLikeLawFirm(entity)).toBe(true);
  });

  it.each([
    "Lawson Examplecorp",
    "Examplecorp Inc.",
    "Outlawed Widgets",
    "Paralegalia Corp",
    "Esquire Holdings",
    "",
    null,
    undefined,
  ])("leaves %s alone (whole words only)", (entity) => {
    expect(looksLikeLawFirm(entity)).toBe(false);
  });

  it.each([
    "Example Psychiatry, P.C.",
    "Pat Example MD PLLC",
    "Pat Example, M.D., P.C.",
    "Pat Example PhD PLLC",
    "Pat Example Ph.D., P.C.",
    "Example Psychologist PLLC",
    "Example Radiology LLP",
    "Example Medical Legal Associates",
    "Example Physician Services PLLC",
    "Example Physicians, P.C.",
    "Example Health Law Partners",
  ])("excludes the medical practice %s", (entity) => {
    expect(looksLikeLawFirm(entity)).toBe(false);
  });

  it("keeps the marker and exclusion lists in one exported constant", () => {
    expect(LAW_FIRM_HEURISTIC.markers).toEqual(expect.arrayContaining(["LLP", "PLLC", "P.C."]));
    expect(LAW_FIRM_HEURISTIC.exclusions).toEqual(expect.arrayContaining(["MD", "Health"]));
  });
});

describe("isExpertWitnessType / isPossibleLawFirmDisclosure", () => {
  it("Expert Witness types are recognized by prefix, case-insensitively", () => {
    expect(isExpertWitnessType("Expert Witness/Medical Legal Consulting")).toBe(true);
    expect(isExpertWitnessType("  expert witness ")).toBe(true);
    expect(isExpertWitnessType("Consulting")).toBe(false);
    expect(isExpertWitnessType("Not Expert Witness")).toBe(false);
    expect(isExpertWitnessType(null)).toBe(false);
  });

  it("a law firm filed as Expert Witness is not flagged; filed elsewhere it is", () => {
    expect(
      isPossibleLawFirmDisclosure("Example LLP", "Expert Witness/Medical Legal Consulting"),
    ).toBe(false);
    expect(isPossibleLawFirmDisclosure("Example LLP", "Consulting")).toBe(true);
    expect(isPossibleLawFirmDisclosure("Example LLP", null)).toBe(true);
    expect(isPossibleLawFirmDisclosure("Examplecorp", "Consulting")).toBe(false);
  });

  it("isBlank", () => {
    expect(isBlank(null)).toBe(true);
    expect(isBlank("   ")).toBe(true);
    expect(isBlank("x")).toBe(false);
  });
});

function row(over: Partial<CoiDataQualityRow> & { id: string }): CoiDataQualityRow {
  return {
    cwid: "zz0001",
    scholarName: "Pat Example",
    deptName: null,
    entity: "Examplecorp",
    activityType: "Consulting",
    activityGroup: "Consulting",
    value: "0-$4,999",
    ...over,
  };
}

describe("toDataQualityRow", () => {
  it("decodes and trims the company, trims type/group, blank → null", () => {
    const r = toDataQualityRow({
      id: "a1",
      cwid: "zz0002",
      preferred_name: " Sam Sample ",
      dept_name: null,
      entity: "Example &amp; Sample LLP   ",
      activity_type: "  ",
      activity_group: null,
      value: " 0-$4,999 ",
    });
    expect(r).toEqual({
      id: "a1",
      cwid: "zz0002",
      scholarName: "Sam Sample",
      deptName: null,
      entity: "Example & Sample LLP",
      activityType: null,
      activityGroup: null,
      value: "0-$4,999",
    });
  });

  it("falls back to the CWID only when there is no name", () => {
    expect(toDataQualityRow({ id: "a", cwid: "zz0003", entity: "" }).scholarName).toBe("zz0003");
  });
});

describe("buildDataQuality", () => {
  const rows = [
    row({ id: "1", activityType: "Board Member", activityGroup: null }),
    row({ id: "2", activityType: "Board Member", activityGroup: null, scholarName: "Alex Sample" }),
    row({ id: "3", activityType: "Speaker", activityGroup: null }),
    row({ id: "4", activityType: null, activityGroup: null }),
    row({ id: "5", activityType: null, activityGroup: "Consulting" }),
    row({ id: "6", entity: "Example LLP", activityType: "Consulting" }),
    row({
      id: "7",
      entity: "Example LLP",
      activityType: "Expert Witness/Medical Legal Consulting",
    }),
    row({ id: "8" }),
  ];

  it("groups ungrouped types (most rows first), blank types apart, law firms apart", () => {
    const dq = buildDataQuality(rows, DEFAULT_DATA_QUALITY_PARAMS.pages);
    expect(dq.checked).toBe(8);
    expect(dq.noGroup.total).toBe(3);
    expect(dq.noGroup.types.map((t) => [t.activityType, t.rows.map((r) => r.id)])).toEqual([
      ["Board Member", ["2", "1"]],
      ["Speaker", ["3"]],
    ]);
    expect(dq.blanktype.rows.map((r) => r.id)).toEqual(["4", "5"]);
    expect(dq.lawfirm.rows.map((r) => r.id)).toEqual(["6"]);
  });

  it("pages each list on its own, clamping past the end", () => {
    const many = Array.from({ length: 5 }, (_, i) =>
      row({ id: `b${i}`, activityType: null, scholarName: `Scholar ${i}` }),
    );
    const dq = buildDataQuality(many, { blanktype: 9, lawfirm: 1 }, 2);
    expect(dq.blanktype).toMatchObject({ total: 5, page: 3, totalPages: 3 });
    expect(dq.blanktype.rows.map((r) => r.id)).toEqual(["b4"]);
    expect(dq.lawfirm).toMatchObject({ total: 0, page: 1, totalPages: 1, rows: [] });
  });
});

describe("loadCoiDataQuality", () => {
  it("one read of coi_activity, scoped to live non-student WCM scholars", async () => {
    const $queryRaw = vi.fn(async () => [
      {
        id: "1",
        cwid: "zz0001",
        preferred_name: "Pat Example",
        entity: "Example LLP",
        activity_type: "Consulting",
        activity_group: "Consulting",
        value: null,
      },
    ]);
    const dq = await loadCoiDataQuality({ $queryRaw } as never, DEFAULT_DATA_QUALITY_PARAMS);
    expect($queryRaw).toHaveBeenCalledOnce();
    const sql = ($queryRaw.mock.calls[0] as unknown[])[0] as { sql: string; values: unknown[] };
    expect(sql.sql).toContain("FROM coi_activity a");
    expect(sql.sql).toContain("s.deleted_at IS NULL");
    expect(sql.values).toEqual(expect.arrayContaining(["doctoral_student", "affiliate_alumni"]));
    expect(dq.lawfirm.total).toBe(1);
  });
});

describe("Data quality params", () => {
  it("parses each list's page; junk → 1", () => {
    expect(parseCoiDataQualityParams({ bp: "2", lp: "x" })).toEqual({
      pages: { blanktype: 2, lawfirm: 1 },
    });
  });
  it("builds hrefs omitting defaults, optionally at a section", () => {
    expect(dataQualityHref()).toBe("/edit/coi?tab=dataquality");
    expect(dataQualityHref({ lawfirm: 2 }, "lawfirm")).toBe(
      "/edit/coi?tab=dataquality&lp=2#coi-dq-lawfirm",
    );
  });
});
