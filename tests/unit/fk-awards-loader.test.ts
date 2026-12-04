import { beforeEach, describe, expect, it, vi } from "vitest";

const rows = vi.hoisted(() => ({
  memberships: [] as Record<string, unknown>[],
  programs: [] as Record<string, unknown>[],
}));

vi.mock("@/lib/db", () => {
  const none = { findMany: vi.fn().mockResolvedValue([]) };
  return {
    db: {
      read: {
        grant: {
          findMany: vi.fn().mockResolvedValue([
            { cwid: "a1", role: "PI", mechanism: "K08", awardNumber: "K08CA1", externalId: "x1", title: "t", startDate: new Date("2025-01-01"), endDate: new Date("2029-12-31") },
            { cwid: "b2", role: "PI", mechanism: "F32", awardNumber: "F32CA2", externalId: "x2", title: "t", startDate: new Date("2025-01-01"), endDate: new Date("2027-12-31") },
          ]),
        },
        centerMembership: { findMany: vi.fn(async () => rows.memberships) },
        centerProgram: { findMany: vi.fn(async () => rows.programs) },
        phdMentorRelationship: none,
        postdocMentorRelationship: none,
        aocMentee: none,
        frtMentee: none,
        scholar: {
          findMany: vi.fn().mockResolvedValue([
            { cwid: "a1", preferredName: "A One", roleCategory: "full_time_faculty" },
            { cwid: "b2", preferredName: "B Two", roleCategory: "full_time_faculty" },
          ]),
        },
      },
    },
  };
});

import { parseFkAwardsParams } from "@/lib/edit/fk-awards";
import { loadFkAwards } from "@/lib/edit/fk-awards.server";

const member = (cwid: string, extra: Record<string, unknown>) => ({
  cwid,
  programCode: null,
  startDate: null,
  endDate: null,
  membershipType: null,
  membershipRoleKey: "member",
  ...extra,
});

const holders = async () =>
  (await loadFkAwards("c", parseFkAwardsParams(new URLSearchParams()))).awards
    .filter((a) => a.category === "member")
    .map((a) => a.holderCwid)
    .sort();

describe("loadFkAwards member selection", () => {
  beforeEach(() => {
    rows.memberships = [
      member("a1", {}),
      member("b2", { membershipRoleKey: "invited" }),
    ];
  });

  it("a program-less center counts every non-invited member", async () => {
    rows.programs = [];
    expect(await holders()).toEqual(["a1"]);
  });

  it("a center with programs counts research members only", async () => {
    rows.programs = [{ code: "p", label: "P" }];
    rows.memberships = [member("a1", {}), member("b2", { membershipType: "research", membershipRoleKey: "research" })];
    expect(await holders()).toEqual(["b2"]);
  });
});
