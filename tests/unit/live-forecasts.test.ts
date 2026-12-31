import { expect, it } from "vitest";

import { liveOpportunityFilters, liveOpportunityWhere } from "@/lib/api/match-opportunities";

const now = new Date("2026-12-31T18:00:00Z");

it("drops an undated forecast listed over a year ago, by the same rule in the database and the index", () => {
  // Any one of these keeps a grant live. No listing date is not evidence of age, so it stays.
  expect(liveOpportunityWhere(now).AND[1]).toEqual({
    OR: [
      { status: { not: "forecasted" } },
      { dueDate: { not: null } },
      { openDate: null },
      { openDate: { gte: new Date("2025-12-31") } },
    ],
  });
  expect(liveOpportunityFilters(now)).toContainEqual({
    bool: {
      should: [
        { bool: { must_not: { term: { status: "forecasted" } } } },
        { exists: { field: "dueDate" } },
        { bool: { must_not: { range: { openDate: { lt: "2025-12-31" } } } } },
      ],
      minimum_should_match: 1,
    },
  });
});
