/**
 * `components/edit/coi-office/coi-data-quality.tsx` render checks: counts,
 * the three sections, mono CWIDs, and scholar links only for item-level
 * viewers. Synthetic data only.
 */
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { CoiDataQualityView } from "@/components/edit/coi-office/coi-data-quality";
import type { CoiDataQuality, CoiDataQualityRow } from "@/lib/api/coi-office-data-quality";
import { DEFAULT_DATA_QUALITY_PARAMS } from "@/lib/edit/coi-office-params";

const ROW: CoiDataQualityRow = {
  id: "r1",
  cwid: "zz9001",
  scholarName: "Pat Example",
  deptName: "Department of Examples",
  entity: "Example & Sample LLP",
  activityType: "Consulting",
  activityGroup: null,
  value: "$5,000-$9,999",
};

function data(over: Partial<CoiDataQuality> = {}): CoiDataQuality {
  return {
    checked: 10,
    noGroup: { total: 1, types: [{ activityType: "Consulting", rows: [ROW] }] },
    blanktype: {
      total: 1,
      page: 1,
      totalPages: 1,
      rows: [{ ...ROW, id: "r2", activityType: null, activityGroup: "Board" }],
    },
    lawfirm: { total: 120, page: 2, totalPages: 3, rows: [{ ...ROW, id: "r3" }] },
    ...over,
  };
}

describe("CoiDataQualityView", () => {
  it("renders the three sections with counts that link to their section", () => {
    render(
      <CoiDataQualityView params={DEFAULT_DATA_QUALITY_PARAMS} data={data()} itemLevel={false} />,
    );
    expect(screen.getByTestId("coi-dq-nogroup-count").textContent).toContain(
      "(1 type, 1 disclosure)",
    );
    expect(screen.getByTestId("coi-dq-nogroup-count").getAttribute("href")).toBe(
      "/edit/coi?tab=dataquality#coi-dq-nogroup",
    );
    expect(screen.getByTestId("coi-dq-blanktype-count").textContent).toContain("(1 disclosure)");
    expect(screen.getByTestId("coi-dq-lawfirm-count").textContent).toContain("(120 disclosures)");
    const law = screen.getByTestId("coi-dq-lawfirm");
    expect(within(law).getByText("Example & Sample LLP")).toBeTruthy();
    expect(within(law).getByText("$5,000-$9,999")).toBeTruthy();
    expect(within(law).getByText("Page 2 of 3")).toBeTruthy();
    expect(within(law).getByText("Next →").getAttribute("href")).toBe(
      "/edit/coi?tab=dataquality&lp=3#coi-dq-lawfirm",
    );
  });

  it("an ungrouped type expands to its rows", () => {
    render(
      <CoiDataQualityView params={DEFAULT_DATA_QUALITY_PARAMS} data={data()} itemLevel={false} />,
    );
    const type = screen.getByTestId("coi-dq-nogroup-type");
    expect(type.tagName).toBe("DETAILS");
    expect(within(type).getAllByTestId("coi-dq-nogroup-row")).toHaveLength(1);
  });

  it("not item-level: names are plain text, CWIDs mono", () => {
    render(
      <CoiDataQualityView params={DEFAULT_DATA_QUALITY_PARAMS} data={data()} itemLevel={false} />,
    );
    const law = screen.getByTestId("coi-dq-lawfirm");
    expect(within(law).getByText("Pat Example").closest("a")).toBeNull();
    expect(within(law).getByText("zz9001").className).toContain("font-mono");
  });

  it("item-level: names link to the COI scholar page", () => {
    render(<CoiDataQualityView params={DEFAULT_DATA_QUALITY_PARAMS} data={data()} itemLevel />);
    const law = screen.getByTestId("coi-dq-lawfirm");
    expect(within(law).getByText("Pat Example").closest("a")?.getAttribute("href")).toBe(
      "/edit/coi/scholar/zz9001",
    );
  });

  it("empty sections say None", () => {
    const empty = { total: 0, page: 1, totalPages: 1, rows: [] };
    render(
      <CoiDataQualityView
        params={DEFAULT_DATA_QUALITY_PARAMS}
        data={data({ noGroup: { total: 0, types: [] }, blanktype: empty, lawfirm: empty })}
        itemLevel={false}
      />,
    );
    expect(screen.getAllByText("None.")).toHaveLength(3);
  });
});
