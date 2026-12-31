/** A strong fit count on the dashboard is the length of the list of people it opens. */
import { describe, expect, it, vi } from "vitest";

const early = {
  school: "yes", trainee: "?", aimed: "no", staff: "?", early: "yes", senior: "no",
  phd: "?", md: "?", part: "?", member: "", window: "", quote: "",
};
const reading = { eligibility: early, anyField: false, rosterHash: "h" };
vi.mock("@/lib/funding/list", () => ({
  loadFundingList: async () => [{ id: "g1", title: "Early Career Award", prize: false, status: "open" }],
}));
vi.mock("@/lib/db", () => ({
  db: {
    read: {
      opportunity: {
        findMany: async () => [
          { opportunityId: "g1", title: "Early Career Award", mechanism: null, openDate: null, firstSeen: null, reading },
        ],
      },
      scholar: {
        findMany: async () => [
          { cwid: "junior", primaryTitle: "Assistant Professor of Medicine", appointments: [] },
          { cwid: "senior", primaryTitle: "Professor of Medicine", appointments: [] },
        ],
      },
      opportunityMatch: {
        findMany: async () =>
          ["junior", "senior", "left"].map((cwid) => ({ opportunityId: "g1", cwid, mark: 3, closeMark: null })),
      },
    },
  },
}));

import { loadInsightGrants } from "@/lib/funding/insights.server";

describe("strong fit counts", () => {
  it("leave out people past the call's career stage and people who are not current faculty", async () => {
    const [g] = await loadInsightGrants(new Date("2026-12-31T12:00:00Z"), false);
    expect(g).toMatchObject({ state: "matched", strong: 1 });
  });
});
