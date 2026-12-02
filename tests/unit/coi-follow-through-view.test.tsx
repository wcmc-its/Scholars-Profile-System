/**
 * `components/edit/coi-office/coi-follow-through.tsx` render checks: the
 * right-aligned columns keep their base classes, and each row's Papers count
 * opens the list it counts (the scholar's page). Synthetic data only.
 */
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { CoiFollowThroughView } from "@/components/edit/coi-office/coi-follow-through";
import type {
  CoiFollowThroughRow,
  CoiFollowThroughSection,
} from "@/lib/api/coi-office-followthrough";
import { DEFAULT_FOLLOW_THROUGH_PARAMS } from "@/lib/edit/coi-office-params";

const ROW: CoiFollowThroughRow = {
  cwid: "zz9001",
  scholarName: "Pat Example",
  deptName: "Department of Examples",
  companyKey: "Examplecorp",
  companyName: "Examplecorp",
  papers: 3,
  tier: "High",
  status: "new",
  daysOpen: 120,
  lastSeen: null,
  firstSeen: "2026-07-01",
  reopened: null,
  hasDisclosures: true,
};

function section(rows: CoiFollowThroughRow[]): CoiFollowThroughSection {
  return { total: rows.length, papers: 3, page: 1, totalPages: 1, rows };
}

describe("CoiFollowThroughView", () => {
  it("right-aligned columns keep their base classes (space-separated)", () => {
    render(
      <CoiFollowThroughView
        params={DEFAULT_FOLLOW_THROUGH_PARAMS}
        data={{ ignored: section([ROW]), disclosed: section([]), reopened: section([]) }}
      />,
    );
    const ignored = screen.getByTestId("coi-ft-ignored");
    const th = within(ignored).getByText("Papers").closest("th")!;
    expect(th.className.split(" ")).toEqual(expect.arrayContaining(["font-medium", "text-right"]));
    const td = within(ignored).getByTestId("coi-ft-papers").closest("td")!;
    expect(td.className.split(" ")).toEqual(
      expect.arrayContaining(["align-top", "text-right", "tabular-nums"]),
    );
  });

  it("the Papers count links to the scholar's page", () => {
    render(
      <CoiFollowThroughView
        params={DEFAULT_FOLLOW_THROUGH_PARAMS}
        data={{ ignored: section([ROW]), disclosed: section([]), reopened: section([]) }}
      />,
    );
    const link = screen.getByLabelText("3 papers of Pat Example naming Examplecorp");
    expect(link.getAttribute("href")).toBe("/edit/coi/scholar/zz9001");
    expect(link.textContent).toBe("3");
  });
});
