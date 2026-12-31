import { expect, it } from "vitest";

import { type Copy, dropMissing } from "@/etl/grant-match-copy/rows";

const at = "2026-12-30T00:00:00.000Z";
const reading = (opportunityId: string) =>
  ({ opportunityId, textHash: "h", about: "", who: "", terms: [], anyField: false, eligibility: {}, model: "m", readAt: at }) satisfies Copy["readings"][number];

it("drops rows whose grant or person the target doesn't have, and counts each once", () => {
  const all: Copy = {
    readings: [reading("g1"), reading("gone")],
    people: [
      { cwid: "abc1001", profileHash: "h", readAt: at },
      { cwid: "zzz9999", profileHash: "h", readAt: at },
    ],
    matches: [
      { opportunityId: "g1", cwid: "abc1001", mark: 3 },
      { opportunityId: "g1", cwid: "zzz9999", mark: 3 },
      { opportunityId: "gone", cwid: "abc1001", mark: 2 },
    ],
  };
  const { copy, missingGrants, missingPeople } = dropMissing(all, new Set(["g1"]), new Set(["abc1001"]));
  expect(copy.readings.map((r) => r.opportunityId)).toEqual(["g1"]);
  expect(copy.people.map((p) => p.cwid)).toEqual(["abc1001"]);
  expect(copy.matches).toEqual([{ opportunityId: "g1", cwid: "abc1001", mark: 3 }]);
  expect([missingGrants, missingPeople]).toEqual([1, 1]);
});
