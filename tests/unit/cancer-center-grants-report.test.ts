/**
 * `loadCenterActiveGrants` (`lib/edit/cancer-center-grants-report.ts`), the
 * query behind `/edit/reports/4` ("Grants active as of a date").
 *
 * Membership resolution (`loadActiveCenterMemberCwids`) is mocked at the
 * module level — it is not parameterized (it owns its own `@/lib/db` import,
 * cached with React `cache()`), so mocking `@/lib/api/centers` is the way to
 * control it. The `grant` / `scholar` reads the function under test DOES take
 * as a parameter are exercised with a hand-built fake client, matching
 * `tests/unit/center-scholar-count-live.test.ts`'s convention for a
 * `Pick<PrismaClient, …>`-typed dependency.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { loadActiveCenterMemberCwidsMock } = vi.hoisted(() => ({
  loadActiveCenterMemberCwidsMock: vi.fn(),
}));

vi.mock("@/lib/api/centers", () => ({
  loadActiveCenterMemberCwids: loadActiveCenterMemberCwidsMock,
}));

import {
  filterGrants,
  parseGrantsParams,
  loadCenterActiveGrants,
  type CenterActiveGrantsClient,
} from "@/lib/edit/cancer-center-grants-report";

type GrantRow = {
  cwid: string;
  title: string;
  role: string;
  funder: string;
  primeSponsor: string | null;
  primeSponsorRaw: string | null;
  startDate: Date;
  endDate: Date;
  awardNumber?: string | null;
  externalId: string;
};

type ScholarRow = { cwid: string; preferredName: string };

/** Minimal stand-in for the two queries the function issues. */
function clientWith(grants: GrantRow[], scholars: ScholarRow[]): CenterActiveGrantsClient {
  return {
    grant: {
      findMany: async ({ where }: { where: { cwid: { in: string[] } } }) =>
        grants.filter((g) => where.cwid.in.includes(g.cwid)),
    },
    scholar: {
      findMany: async ({ where }: { where: { cwid: { in: string[] } } }) =>
        scholars.filter((s) => where.cwid.in.includes(s.cwid)),
    },
  } as unknown as CenterActiveGrantsClient;
}

const day = (iso: string) => new Date(iso);

function grant(overrides: Partial<GrantRow> & { cwid: string; title: string }): GrantRow {
  return {
    externalId: `MANUAL-${overrides.title}-${overrides.cwid}`,
    role: "PI",
    funder: "NIH",
    primeSponsor: null,
    primeSponsorRaw: null,
    startDate: day("2020-01-01"),
    endDate: day("2030-01-01"),
    ...overrides,
  };
}

beforeEach(() => {
  loadActiveCenterMemberCwidsMock.mockReset();
});

describe("loadCenterActiveGrants", () => {
  it("returns [] without querying grants when the center has no active members", async () => {
    loadActiveCenterMemberCwidsMock.mockResolvedValue([]);
    let queried = false;
    const client = {
      grant: { findMany: async () => { queried = true; return []; } },
      scholar: { findMany: async () => [] },
    } as unknown as CenterActiveGrantsClient;

    const rows = await loadCenterActiveGrants("meyer", { from: day("2026-06-01"), to: day("2026-06-01") }, client);
    expect(rows).toEqual([]);
    expect(queried).toBe(false);
  });

  it("shows the award number and the other members on the same InfoEd account", async () => {
    loadActiveCenterMemberCwidsMock.mockResolvedValue(["aaa1001", "bbb2002", "ccc3003"]);
    const client = clientWith(
      [
        grant({ cwid: "aaa1001", title: "Shared", awardNumber: "5 R01 HL158965-04", externalId: "INFOED-12345-aaa1001" }),
        grant({ cwid: "bbb2002", title: "Shared", awardNumber: "5 R01 HL158965-04", externalId: "INFOED-12345-bbb2002" }),
        grant({ cwid: "ccc3003", title: "Solo", externalId: "INFOED-99999-ccc3003" }),
      ],
      [
        { cwid: "aaa1001", preferredName: "Ada Faculty" },
        { cwid: "bbb2002", preferredName: "Bo Faculty" },
        { cwid: "ccc3003", preferredName: "Cy Faculty" },
      ],
    );
    const rows = await loadCenterActiveGrants("meyer", { from: day("2026-06-01"), to: day("2026-06-01") }, client);
    expect(rows.map((r) => [r.piName, r.awardNumber, r.otherMembers])).toEqual([
      ["Ada Faculty", "5 R01 HL158965-04", ["Bo Faculty"]],
      ["Bo Faculty", "5 R01 HL158965-04", ["Ada Faculty"]],
      ["Cy Faculty", null, []],
    ]);
  });

  it("keeps only grants active as of the chosen date", async () => {
    loadActiveCenterMemberCwidsMock.mockResolvedValue(["aaa1001", "bbb2002"]);
    const client = clientWith(
      [
        grant({ cwid: "aaa1001", title: "Active one" }),
        grant({
          cwid: "bbb2002",
          title: "Ended long ago",
          startDate: day("2010-01-01"),
          endDate: day("2015-01-01"),
        }),
      ],
      [
        { cwid: "aaa1001", preferredName: "Ada Faculty" },
        { cwid: "bbb2002", preferredName: "Bo Faculty" },
      ],
    );

    const rows = await loadCenterActiveGrants("meyer", { from: day("2026-06-01"), to: day("2026-06-01") }, client);
    expect(rows.map((r) => r.title)).toEqual(["Active one"]);
  });

  it("sorts rows by the row's member's last name", async () => {
    loadActiveCenterMemberCwidsMock.mockResolvedValue(["zzz9001", "aaa1001"]);
    const client = clientWith(
      [grant({ cwid: "zzz9001", title: "Z project" }), grant({ cwid: "aaa1001", title: "A project" })],
      [
        { cwid: "zzz9001", preferredName: "Zack Ainsworth" },
        { cwid: "aaa1001", preferredName: "Amy Bell" },
      ],
    );

    const rows = await loadCenterActiveGrants("meyer", { from: day("2026-06-01"), to: day("2026-06-01") }, client);
    // Sorted by extracted SURNAME — "Ainsworth" precedes "Bell" — not by the
    // preferredName's leading given-name token ("Amy" precedes "Zack").
    expect(rows.map((r) => r.piName)).toEqual(["Zack Ainsworth", "Amy Bell"]);
  });

  it("resolves sponsor as primeSponsor, else a canonicalized primeSponsorRaw, else the legacy funder", async () => {
    loadActiveCenterMemberCwidsMock.mockResolvedValue(["aaa1001", "bbb2002", "ccc3003"]);
    const client = clientWith(
      [
        grant({ cwid: "aaa1001", title: "P1", primeSponsor: "NCI", funder: "NIH" }),
        grant({
          cwid: "bbb2002",
          title: "P2",
          primeSponsorRaw: "National Science Foundation",
          funder: "Legacy Funder",
        }),
        grant({ cwid: "ccc3003", title: "P3", funder: "Legacy Funder Only" }),
      ],
      [
        { cwid: "aaa1001", preferredName: "Ada Faculty" },
        { cwid: "bbb2002", preferredName: "Bo Faculty" },
        { cwid: "ccc3003", preferredName: "Cy Faculty" },
      ],
    );

    const rows = await loadCenterActiveGrants("meyer", { from: day("2026-06-01"), to: day("2026-06-01") }, client);
    const sponsorByTitle = new Map(rows.map((r) => [r.title, r.sponsor]));
    expect(sponsorByTitle.get("P1")).toBe("NCI");
    expect(sponsorByTitle.get("P2")).toBe("NSF");
    expect(sponsorByTitle.get("P3")).toBe("Legacy Funder Only");
  });

  it("falls back to the cwid as the display name when no Scholar row resolves", async () => {
    loadActiveCenterMemberCwidsMock.mockResolvedValue(["aaa1001"]);
    const client = clientWith([grant({ cwid: "aaa1001", title: "Orphan grant" })], []);

    const rows = await loadCenterActiveGrants("meyer", { from: day("2026-06-01"), to: day("2026-06-01") }, client);
    expect(rows).toEqual([
      expect.objectContaining({ cwid: "aaa1001", piName: "aaa1001", title: "Orphan grant" }),
    ]);
  });
});

describe("report 4 date window", () => {
  it("includes a grant active at any point in the window and flags ones that started inside it", async () => {
    loadActiveCenterMemberCwidsMock.mockResolvedValue(["aaa1001"]);
    const client = clientWith(
      [
        grant({ cwid: "aaa1001", title: "Old", startDate: day("2018-01-01"), endDate: day("2021-06-30") }),
        grant({ cwid: "aaa1001", title: "New", startDate: day("2023-03-01"), endDate: day("2028-02-28") }),
        grant({ cwid: "aaa1001", title: "Future", startDate: day("2027-01-01"), endDate: day("2031-01-01") }),
      ],
      [{ cwid: "aaa1001", preferredName: "Ada Faculty" }],
    );
    const rows = await loadCenterActiveGrants("meyer", { from: day("2022-01-01"), to: day("2026-12-31") }, client);
    // "Old" ended mid-2021 but its 12-month grace reaches into 2022.
    expect(rows.map((r) => [r.title, r.isNew])).toEqual([
      ["Old", false],
      ["New", true],
    ]);
  });

  it("does not flag a later record of an award the member already held", async () => {
    loadActiveCenterMemberCwidsMock.mockResolvedValue(["aaa1001"]);
    const client = clientWith(
      [
        grant({ cwid: "aaa1001", title: "Intercepting progression", startDate: day("2019-09-01"), endDate: day("2025-02-28") }),
        grant({ cwid: "aaa1001", title: "Intercepting  Progression.", startDate: day("2022-09-01"), endDate: day("2025-02-28") }),
        grant({ cwid: "aaa1001", title: "R01 year one", awardNumber: "1R01CA123456-01", startDate: day("2018-01-01"), endDate: day("2023-01-01") }),
        grant({ cwid: "aaa1001", title: "R01 renewal", awardNumber: "2R01CA123456-06", startDate: day("2023-01-02"), endDate: day("2028-01-01") }),
        grant({ cwid: "aaa1001", title: "Truly new", awardNumber: "R21CA999999", startDate: day("2024-01-01"), endDate: day("2026-01-01") }),
      ],
      [{ cwid: "aaa1001", preferredName: "Ada Faculty" }],
    );
    const rows = await loadCenterActiveGrants("meyer", { from: day("2022-01-01"), to: day("2026-12-31") }, client);
    expect(rows.filter((r) => r.isNew).map((r) => r.title)).toEqual(["Truly new"]);
  });

  it("parses from/to, keeps legacy asOf, swaps a reversed window, and reads pi/new", () => {
    const a = parseGrantsParams(new URLSearchParams("from=2026-12-31&to=2022-01-01&pi=aaa1001&pi=bbb2002&new=1"));
    expect([a.fromIso, a.toIso, [...a.pis], a.newOnly]).toEqual(["2022-01-01", "2026-12-31", ["aaa1001", "bbb2002"], true]);
    const b = parseGrantsParams(new URLSearchParams("asOf=2026-06-30"));
    expect([b.fromIso, b.toIso, b.pis.size, b.newOnly]).toEqual(["2026-06-30", "2026-06-30", 0, false]);
    const c = parseGrantsParams(new URLSearchParams("from=garbage&to=2026-13-45"));
    expect(c.fromIso).toBe(c.toIso);
  });

  it("filters by investigator and by new", () => {
    const g = (cwid: string, isNew: boolean) =>
      ({ cwid, isNew, piName: cwid, title: "", sponsor: "", role: "PI", startDate: day("2024-01-01"), endDate: day("2025-01-01"), awardNumber: null, otherMembers: [] });
    const rows = [g("aaa1001", true), g("aaa1001", false), g("bbb2002", true)];
    expect(filterGrants(rows, { pis: new Set(["aaa1001"]), newOnly: false })).toHaveLength(2);
    expect(filterGrants(rows, { pis: new Set(), newOnly: true }).map((r) => r.cwid)).toEqual(["aaa1001", "bbb2002"]);
  });
});
