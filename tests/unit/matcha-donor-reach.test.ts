/**
 * Matcha Donor interest:
 *  - the reach record (`loadDonorReach`): open trials led (any sponsor), papers cited in
 *    guidelines (on topic under each person's own descriptors), the newest clip, and the
 *    profile's hide switches;
 *  - the reach flag and its wording: trials first, a zero never written;
 *  - how a Donor summary names the person (`referAsName`, `nameAsReferAs`).
 * Mocks the DB and the index. Names are invented.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { read } = vi.hoisted(() => ({
  read: {
    personClinicalTrial: { findMany: vi.fn() },
    newsMention: { findMany: vi.fn() },
    fieldOverride: { findMany: vi.fn() },
  },
}));
const mockSearch = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db", () => ({ db: { read } }));
vi.mock("@/lib/search", () => ({
  PUBLICATIONS_INDEX: "scholars-publications",
  searchClient: () => ({ search: mockSearch }),
}));
vi.mock("@/lib/llm/client", () => ({ bedrockClient: vi.fn(), BEDROCK_CACHE_POINT: {} }));

import {
  DONOR_CITED_KINDS,
  citedPapersQuery,
  loadDonorReach,
} from "@/lib/api/matcha-translational-record";
import { nameAsReferAs } from "@/lib/api/matcha-brief";
import {
  citedPapersText,
  nameSurname,
  personFlags,
  reachFlag,
  referAsName,
  type MatchaCitedPapers,
  type MatchaDonorReach,
  type MatchaPersonFacts,
} from "@/lib/edit/matcha-person-facts";
import { MATCHA_PURPOSES } from "@/lib/edit/matcha-purposes";

const none: MatchaPersonFacts = {
  leadershipTitles: [],
  namedProfessorship: null,
  honors: [],
  seesPatients: false,
};
const papers = (count: number, fromYear: number, toYear: number): MatchaCitedPapers => ({
  count,
  fromYear,
  toYear,
});
const reach = (over: Partial<MatchaDonorReach> = {}): MatchaDonorReach => ({
  openTrials: [],
  recentClip: null,
  ...over,
});

describe("Donor reach display", () => {
  it("says papers are cited in guidelines, with their years", () => {
    expect(citedPapersText(papers(4, 2009, 2021), "guidelines", true)).toBe(
      "4 papers on this topic cited in guidelines (2009 to 2021)",
    );
    expect(citedPapersText(papers(1, 2015, 2015), "guidelines", false, true)).toBe(
      "1 paper (2015) cited in guidelines",
    );
  });

  it("flags the open trials led first, else the papers cited in guidelines, never a zero", () => {
    const trial = { title: "An example trial", nctNumber: "NCT00000001" };
    const guidelines = { guidelines: papers(3, 2011, 2019) };
    expect(
      reachFlag({ ...none, reach: reach({ openTrials: [trial, trial], onTopic: guidelines }) }),
    ).toBe("Leads 2 open trials");
    expect(reachFlag({ ...none, reach: reach({ openTrials: [trial] }) })).toBe(
      "Leads 1 open trial",
    );
    // On topic when the topic is known, even when that is empty; else the whole career.
    expect(reachFlag({ ...none, reach: reach({ onTopic: guidelines, career: guidelines }) })).toBe(
      "3 papers (2011 to 2019) cited in guidelines, on this topic",
    );
    expect(reachFlag({ ...none, reach: reach({ onTopic: {}, career: guidelines }) })).toBeNull();
    expect(reachFlag({ ...none, reach: reach({ career: guidelines }) })).toBe(
      "3 papers (2011 to 2019) cited in guidelines",
    );
    expect(reachFlag({ ...none, reach: reach() })).toBeNull();
    expect(reachFlag(none)).toBeNull();
  });

  it("is a Donor row flag after leadership and honors, and no other purpose's", () => {
    const f = {
      ...none,
      leadershipTitles: ["Chief, Example Division"],
      reach: reach({ openTrials: [{ title: "An example trial", nctNumber: null }] }),
    };
    expect(personFlags(MATCHA_PURPOSES.donor.rowFlags, f, {})).toEqual([
      "Chief, Example Division",
      "Leads 1 open trial",
    ]);
    expect(personFlags(MATCHA_PURPOSES.industry.rowFlags, f, {})).toEqual([]);
    expect(personFlags(MATCHA_PURPOSES.press.rowFlags, f, {})).toEqual([]);
  });
});

describe("naming the person in a Donor summary", () => {
  it("picks the surname, keeping particles and dropping suffixes", () => {
    expect(nameSurname("Jane Q. Doe Jr")).toBe("Doe");
    expect(nameSurname("Ype P. de Jong")).toBe("de Jong");
    expect(nameSurname("Ana van der Berg")).toBe("van der Berg");
    expect(nameSurname("Cher")).toBe("Cher");
    expect(nameSurname("")).toBe("");
  });

  it("is Dr. and the surname with a doctorate, else the full name", () => {
    expect(referAsName("Jane Adelman", "MD, MPH")).toBe("Dr. Adelman");
    expect(referAsName("Jane Adelman", "Ph.D.")).toBe("Dr. Adelman");
    expect(referAsName("Ype P. de Jong", "PhD, MD")).toBe("Dr. de Jong");
    expect(referAsName("Jane Adelman", "MPH")).toBe("Jane Adelman");
    expect(referAsName("Jane Adelman", null)).toBe("Jane Adelman");
    // A degree inside another word is not a doctorate.
    expect(referAsName("Jane Adelman", "MDiv")).toBe("Jane Adelman");
  });

  it("replaces the bare surname and the plain full name, never doubling the title", () => {
    expect(nameAsReferAs("Adelman studies X. Adelman's lab", "Dr. Adelman", "Jane Adelman")).toBe(
      "Dr. Adelman studies X. Dr. Adelman's lab",
    );
    expect(
      nameAsReferAs(
        "Jane Adelman studies X; Dr Adelman too. Dr. Adelman.",
        "Dr. Adelman",
        "Jane Adelman",
      ),
    ).toBe("Dr. Adelman studies X; Dr. Adelman too. Dr. Adelman.");
    expect(nameAsReferAs("Long-term work by Long.", "Dr. Long", "Amy Long")).toBe(
      "Long-term work by Dr. Long.",
    );
    expect(
      nameAsReferAs("Silva studies X. Maria Silva leads Y.", "Maria Silva", "Maria Silva"),
    ).toBe("Maria Silva studies X. Maria Silva leads Y.");
    expect(nameAsReferAs("de Jong studies livers.", "Dr. de Jong", "Ype P. de Jong")).toBe(
      "Dr. de Jong studies livers.",
    );
    expect(nameAsReferAs("Adelman studies X.", undefined, "Jane Adelman")).toBe(
      "Adelman studies X.",
    );
  });
});

describe("loadDonorReach", () => {
  const trial = (over: object = {}) => ({
    title: "An example device trial",
    nctNumber: "NCT00000001",
    status: "OPEN TO ACCRUAL",
    ctgovStatus: "RECRUITING",
    phase: "PHASE2",
    principalSponsor: "Example Devices Inc",
    startDate: "2023-05",
    interventions: "Other: Placebo; Device: Example Stent",
    conditions: "Example Disease; Another Disease",
    ...over,
  });
  const slice = (count: number, from: number, to: number) => ({
    doc_count: count,
    fromYear: { value: from },
    toYear: { value: to },
  });
  beforeEach(() => {
    vi.clearAllMocks();
    mockSearch.mockResolvedValue({
      body: {
        aggregations: {
          byCwid: {
            buckets: [
              {
                key: "aaa1001",
                guidelines: slice(5, 2008, 2022),
                guidelinesOnTopic: slice(2, 2015, 2022),
              },
            ],
          },
        },
      },
    });
    read.personClinicalTrial.findMany.mockResolvedValue([
      { cwid: "aaa1001", protocolNumber: "P1", trial: trial() },
      // The same registered trial under a second protocol: listed once.
      { cwid: "aaa1001", protocolNumber: "P2", trial: trial() },
      // ClinicalTrials.gov says it ended.
      {
        cwid: "aaa1001",
        protocolNumber: "P3",
        trial: trial({ nctNumber: "NCT00000003", ctgovStatus: "COMPLETED" }),
      },
      { cwid: "bbb2002", protocolNumber: "P4", trial: trial({ nctNumber: null }) },
    ]);
    read.newsMention.findMany.mockResolvedValue([
      {
        cwid: "aaa1001",
        title: "A newer clip",
        url: "https://example.org/n/2",
        outlet: "Example News",
        publishedAt: new Date("2026-11-02"),
      },
      {
        cwid: "aaa1001",
        title: "An older clip",
        url: "https://example.org/n/1",
        outlet: "Example News",
        publishedAt: new Date("2026-10-01"),
      },
      {
        cwid: "bbb2002",
        title: "A hidden clip",
        url: "https://example.org/n/3",
        outlet: "Example Daily",
        publishedAt: null,
      },
    ]);
    read.fieldOverride.findMany.mockResolvedValue([
      { entityId: "bbb2002", fieldName: "hideClinicalTrials" },
      { entityId: "bbb2002", fieldName: "hideNews" },
    ]);
  });

  it("reads guidelines only, open trials of any sponsor, and published clips", async () => {
    await loadDonorReach(["aaa1001", "bbb2002"], new Map([["aaa1001", ["D000001"]]]), true);
    const queries = mockSearch.mock.calls.map(([q]) => q);
    expect(queries).toContainEqual(
      citedPapersQuery(["aaa1001"], ["D000001"], true, DONOR_CITED_KINDS),
    );
    expect(JSON.stringify(queries)).not.toMatch(/patentFamilyCount|trialCount/);
    expect(read.personClinicalTrial.findMany.mock.calls[0][0].where).toEqual({
      cwid: { in: ["aaa1001", "bbb2002"] },
      role: "Principal Investigator",
      trial: { status: "OPEN TO ACCRUAL" },
    });
    expect(read.newsMention.findMany.mock.calls[0][0].where).toEqual({
      cwid: { in: ["aaa1001", "bbb2002"] },
      outlet: { not: null },
      status: "published",
      showOnProfile: true,
      duplicateOf: null,
    });
  });

  it("builds each record, honoring the profile's hide switches", async () => {
    const out = await loadDonorReach(["aaa1001", "bbb2002"], new Map([["aaa1001", ["D000001"]]]));
    expect(out.get("aaa1001")).toEqual({
      career: { guidelines: { count: 5, fromYear: 2008, toYear: 2022 } },
      onTopic: { guidelines: { count: 2, fromYear: 2015, toYear: 2022 } },
      openTrials: [
        {
          title: "An example device trial",
          nctNumber: "NCT00000001",
          shortTitle: "Example Stent in Example Disease",
          phase: "Phase 2",
          status: "Recruiting",
          startYear: 2023,
          sponsor: "Example Devices Inc",
        },
      ],
      recentClip: {
        title: "A newer clip",
        url: "https://example.org/n/2",
        outlet: "Example News",
        year: 2026,
      },
    });
    // Trials and news hidden on the profile; no descriptors, so on topic is unknown.
    expect(out.get("bbb2002")).toEqual({ career: {}, openTrials: [], recentClip: null });
  });

  it("index down: the cited papers are unknown, and the database facts still load", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockSearch.mockRejectedValue(new Error("index down"));
    const a = (await loadDonorReach(["aaa1001"], new Map([["aaa1001", ["D000001"]]]))).get(
      "aaa1001",
    )!;
    warn.mockRestore();
    expect(Object.hasOwn(a, "career")).toBe(false);
    expect(Object.hasOwn(a, "onTopic")).toBe(false);
    expect(a.openTrials).toHaveLength(1);
    expect(a.recentClip?.title).toBe("A newer clip");
  });
});
