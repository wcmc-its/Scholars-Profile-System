/** `loadFundingList` — what the signed-in funding list shows, and what never leaves the server. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const findMany = vi.fn();
const topicFindMany = vi.fn();
vi.mock("@/lib/db", () => ({
  db: {
    read: {
      opportunity: { findMany: (...a: unknown[]) => findMany(...a) },
      topic: { findMany: (...a: unknown[]) => topicFindMany(...a) },
    },
  },
}));

import { loadFundingList } from "@/lib/funding/list";

const NOW = new Date("2026-12-24T15:00:00Z");
const row = (o: Record<string, unknown> = {}) => ({
  opportunityId: "funder_page:a",
  title: "Pilot &amp; Seed Grant",
  sponsor: "Example Foundation",
  source: "funder_page",
  sourceUrl: "https://example.org/a",
  status: "open",
  openDate: null,
  dueDate: new Date("2027-01-11"),
  dueDateKind: "letter of intent",
  isHonorific: false,
  isBiomedicalRelevant: true,
  awardCeiling: 250000n,
  primaryTopicId: "implementation_science",
  synopsis: "Text",
  eligibilityRaw: "",
  eligibilityFlags: ["us_eligible"],
  eligibility: { career_stages: ["any_faculty", "postdoc"] },
  wcmInternalDeadline: null,
  wcmApplicationLimit: null,
  ingestedAt: new Date("2026-12-01T10:00:00Z"),
  lastConfirmed: new Date("2026-12-23"),
  ...o,
});
const one = async (o: Record<string, unknown> = {}) => {
  findMany.mockResolvedValue([row(o)]);
  return (await loadFundingList(NOW))[0];
};

beforeEach(() => {
  vi.clearAllMocks();
  topicFindMany.mockResolvedValue([]);
});

describe("loadFundingList", () => {
  it("has no deadline for a date decades away, which stands for none", async () => {
    expect((await one({ dueDate: new Date("2076-10-15") })).due).toBeNull();
    expect((await one({ dueDate: new Date("2034-09-30") })).due).toBe("2034-09-30");
  });

  it("reads live, unhidden research grants and never asks for staff columns", async () => {
    await one();
    const { where, select } = findMany.mock.calls[0][0];
    expect(where).toMatchObject({ isResearch: true, suppressedAt: null });
    expect(where.status.in).toContain("open");
    expect(where.OR).toContainEqual({ dueDate: { gte: new Date("2026-12-24") } });
    expect(Object.keys(select).filter((k) => /suppress/i.test(k))).toEqual([]);
  });

  it("maps a grant for display", async () => {
    expect(await one()).toMatchObject({
      title: "Pilot & Seed Grant",
      due: "2027-01-11",
      dueKind: "letter of intent",
      federal: false,
      prize: false,
      limited: false,
      who: ["Faculty", "Postdocs"],
      area: "Implementation science",
      amount: 250000,
      confirmed: "2026-12-23",
      added: "2026-12-01",
    });
  });

  it("hides a federal grant as off-topic only when it is not a health agency's", async () => {
    const fed = { source: "grants_gov", isBiomedicalRelevant: false };
    expect(
      (await one({ ...fed, sponsor: "U.S. National Science Foundation" })).outsideMedicine,
    ).toBe(true);
    for (const sponsor of [
      "National Institutes of Health",
      "Centers for Disease Control and Prevention - ERA",
      "Food and Drug Administration",
      "Substance Abuse and Mental Health Services Adminis",
      "Assistant Secretary for Preparedness and Response",
      "Department of Veterans Affairs",
      "Dept. of the Army -- USAMRAA",
    ]) {
      expect((await one({ ...fed, sponsor })).outsideMedicine).toBe(false);
    }
    // Not judged, or not federal: always shown.
    expect((await one({ source: "grants_gov", isBiomedicalRelevant: null })).outsideMedicine).toBe(
      false,
    );
    expect((await one({ isBiomedicalRelevant: false })).outsideMedicine).toBe(false);
  });

  it("dates a Grants.gov row by its posting, and by its nightly refresh for 'confirmed'", async () => {
    const fed = {
      source: "grants_gov",
      dueDateKind: null,
      lastConfirmed: null,
      openDate: new Date("2026-06-02"),
    };
    expect(await one(fed)).toMatchObject({
      dueKind: "closing",
      confirmed: "2026-12-01",
      added: "2026-06-02",
    });
    expect((await one({ ...fed, status: "forecasted" })).dueKind).toBeNull();
    expect((await one({ ...fed, dueDateKind: "application" })).dueKind).toBe("application");
    expect((await one({ lastConfirmed: null })).confirmed).toBeNull();
  });

  it("calls a federal agency federal when we found the grant on its own site", async () => {
    const at = async (sourceUrl: string) => (await one({ sourceUrl })).federal;
    for (const url of ["https://www.nih.gov/a", "https://simpler.grants.gov/b", "https://arpa-h.gov", "https://www.nsf.gov/c"])
      expect(await at(url)).toBe(true);
    for (const url of ["https://health.ny.gov/a", "https://fnih.org", "https://notnih.gov", "https://nih.gov.example.org", "https://example.org/nih.gov"])
      expect(await at(url)).toBe(false);
    // Its dates still follow the source: only Grants.gov gives a posting date.
    expect(await one({ sourceUrl: "https://www.nih.gov/a" })).toMatchObject({ grantsGov: false, added: "2026-12-01" });
  });

  it("strips tags but keeps less-than and greater-than signs in the text", async () => {
    const eligibilityRaw = "<p>Must be <45 years old and have >2 years of <b>training</b></p>";
    expect((await one({ eligibilityRaw })).eligibility).toBe(
      "Must be <45 years old and have >2 years of training",
    );
  });

  it("spells out a WCM limit given as a bare number", async () => {
    expect((await one({ wcmApplicationLimit: "1" })).wcmLimit).toBe("limit of 1 application");
    expect(await one({ wcmApplicationLimit: "2" })).toMatchObject({
      wcmLimit: "limit of 2 applications",
      limited: true,
    });
    expect((await one({ wcmApplicationLimit: "2 LOIs" })).wcmLimit).toBe("2 LOIs");
  });

  it("links web addresses only, and shows no date for a grant open all year", async () => {
    expect((await one({ sourceUrl: "javascript:alert(1)" })).url).toBeNull();
    expect((await one({ status: "continuous" })).due).toBeNull();
  });
});
