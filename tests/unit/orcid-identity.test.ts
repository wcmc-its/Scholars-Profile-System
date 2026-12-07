/**
 * `loadIdentity` (`ORCID_IDENTITY_DRAWER`): the identity drawer's facts, under
 * the profile's own gates. Fixture people are invented.
 */
import { describe, expect, it, vi } from "vitest";

import { loadIdentity } from "@/lib/edit/orcid-queue.server";

const d = (s: string) => new Date(`${s}T00:00:00Z`);

function client(opts: { hides?: string[]; suppressed?: string[] } = {}) {
  return {
    scholar: {
      findUnique: vi.fn(async () => ({
        preferredName: "Jane Doe",
        fullName: "Jane Q Doe",
        email: "jad0001@example.org",
        roleCategory: "full_time_faculty",
      })),
    },
    appointment: {
      findMany: vi.fn(async () => [
        {
          title: "Old",
          organization: "Medicine",
          startDate: d("2010-01-01"),
          endDate: d("2015-01-01"),
          isPrimary: false,
          externalId: "a1",
        },
        {
          title: "Secondary",
          organization: "Surgery",
          startDate: d("2020-01-01"),
          endDate: d("2099-06-30"), // ends in the future: still active
          isPrimary: false,
          externalId: "a2",
        },
        {
          title: "Primary",
          organization: "Medicine",
          startDate: d("2016-01-01"),
          endDate: null,
          isPrimary: true,
          externalId: "a3",
        },
        {
          title: "Hidden",
          organization: "Medicine",
          startDate: d("2018-01-01"),
          endDate: null,
          isPrimary: false,
          externalId: "a4",
        },
      ]),
      aggregate: vi.fn(async () => ({ _max: { lastRefreshedAt: d("2026-12-01") } })),
    },
    education: {
      aggregate: vi.fn(async () => ({ _max: { lastRefreshedAt: d("2026-12-05") } })),
    },
    training: {
      findMany: vi.fn(async () => [
        {
          type: "Residency",
          institution: "Example Hospital",
          specialty: "Medicine",
          yearFrom: 2008,
          yearTo: 2011,
          externalId: "t1",
        },
        {
          type: "Fellowship",
          institution: "Example Hospital",
          specialty: null,
          yearFrom: 2011,
          yearTo: 2013,
          externalId: "t2",
        },
      ]),
    },
    topicAssignment: { findMany: vi.fn(async () => [{ topic: "a_slug" }, { topic: "b_slug" }]) },
    topic: { findMany: vi.fn(async () => [{ id: "a_slug", label: "Area A" }]) },
    grant: { count: vi.fn(async () => 3) },
    fieldOverride: {
      findMany: vi.fn(async () => (opts.hides ?? []).map((fieldName) => ({ fieldName }))),
    },
    suppression: {
      findMany: vi.fn(async (a: { where: { entityId: { in: string[] } } }) =>
        a.where.entityId.in
          .filter((id) => (opts.suppressed ?? []).includes(id))
          .map((entityId) => ({ entityId })),
      ),
    },
  } as never;
}

describe("loadIdentity", () => {
  it("orders current appointments first (primary, then newest), drops suppressed rows, labels topics", async () => {
    const c = client({ suppressed: ["a4", "t2"] }) as unknown as {
      appointment: { findMany: ReturnType<typeof vi.fn> };
    };
    const id = await loadIdentity(c as never, "jd0001");
    expect(id.appointments.map((a) => a.title)).toEqual(["Primary", "Secondary", "Old"]);
    // As the profile: an active row shows whatever its `showOnProfile`; the flag
    // gates only historical rows.
    expect(c.appointment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          cwid: "jd0001",
          OR: [{ source: { not: "ED-HISTORICAL" } }, { showOnProfile: true }],
        },
      }),
    );
    expect(id.appointments[1]).toMatchObject({ startYear: 2020, endYear: null });
    expect(id.appointments[2]).toMatchObject({ startYear: 2010, endYear: 2015 });
    expect(id.training).toEqual([
      {
        type: "Residency",
        institution: "Example Hospital",
        specialty: "Medicine",
        yearFrom: 2008,
        yearTo: 2011,
      },
    ]);
    expect(id.topics).toEqual(["Area A", "b_slug"]);
    expect(id.activeGrants).toBe(3);
    expect(id.roleLabel).toBeTruthy();
    expect(id.identityChangedAt).toBe("2026-12-05T00:00:00.000Z");
  });

  it("hideEducationYears drops training years; hideEducation drops training", async () => {
    const years = await loadIdentity(client({ hides: ["hideEducationYears"] }), "jd0001");
    expect(years.training.every((t) => t.yearFrom === null && t.yearTo === null)).toBe(true);
    const none = await loadIdentity(client({ hides: ["hideEducation"] }), "jd0001");
    expect(none.training).toEqual([]);
  });
});
