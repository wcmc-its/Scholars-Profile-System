/**
 * Matcha's translational record (Industry):
 *  - the one publications-index query, its bucket parsing, and a failed query read as unknown
 *    (`lib/api/matcha-translational-record.ts`);
 *  - the open-trial, industry-sponsored and industry-agreement definitions;
 *  - the database facts, with the profile's hide switches and grant suppressions;
 *  - the display strings (`lib/edit/matcha-person-facts.ts`): a zero is never written.
 * Mocks the DB and the index. Names are invented.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { read } = vi.hoisted(() => ({
  read: {
    scholarTechnology: { findMany: vi.fn() },
    personClinicalTrial: { findMany: vi.fn() },
    grant: { findMany: vi.fn() },
    fieldOverride: { findMany: vi.fn() },
    suppression: { findMany: vi.fn() },
  },
}));
const mockSearch = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db", () => ({ db: { read } }));
vi.mock("@/lib/search", () => ({
  PUBLICATIONS_INDEX: "scholars-publications",
  searchClient: () => ({ search: mockSearch }),
}));

import {
  TRANSPORT_OPTS,
  ENDED_CTGOV_STATUSES,
  INDUSTRY_AGREEMENT_INTAKE_TYPES,
  INDUSTRY_SPONSOR_CLASS,
  OPEN_TRIAL_STATUS,
  citedPapersQuery,
  isOpenIndustryTrial,
  loadCitedPapers,
  loadTranslationalRecords,
} from "@/lib/api/matcha-translational-record";
import {
  CITED_PAPERS_LISTED,
  citedPapersText,
  personFlags,
  translationalFlag,
  type MatchaCitedPapers,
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
  papers: [],
});

describe("translational record display", () => {
  it("writes the count with the years of the papers, singular and plural", () => {
    expect(citedPapersText(papers(3, 2011, 2017), "patents", true)).toBe(
      "3 papers on this topic cited by patents (2011 to 2017)",
    );
    expect(citedPapersText(papers(1, 2015, 2015), "patents", true)).toBe(
      "1 paper on this topic cited by patents (2015)",
    );
    expect(citedPapersText(papers(12, 1998, 2019), "trials", false)).toBe(
      "12 papers cited by trials (1998 to 2019)",
    );
  });

  it("puts the count and years first where the end is cut off (the row flag)", () => {
    expect(citedPapersText(papers(3, 2011, 2017), "patents", true, true)).toBe(
      "3 papers (2011 to 2017) cited by patents, on this topic",
    );
    expect(citedPapersText(papers(1, 2015, 2015), "patents", false, true)).toBe(
      "1 paper (2015) cited by patents",
    );
    // The flag pill shows about 36 characters: the years end inside that.
    const longest = citedPapersText(papers(1234, 1998, 2019), "patents", true, true)!;
    expect(longest.indexOf(")")).toBeLessThan(30);
    expect(citedPapersText(papers(0, 2015, 2015), "patents", true, true)).toBeNull();
  });

  it("writes nothing for no papers, never a zero", () => {
    expect(citedPapersText(undefined, "patents", true)).toBeNull();
    expect(citedPapersText(papers(0, 2015, 2015), "patents", false)).toBeNull();
  });

  it("flags the on-topic papers when the topic is known, else the whole career", () => {
    const career = { patents: papers(12, 1998, 2019) };
    const record = { technologies: [], industryTrials: [], industryAgreements: [] };
    // Known on topic: its count, even beside a larger career count.
    expect(
      translationalFlag({
        ...none,
        translational: { ...record, career, onTopic: { patents: papers(3, 2011, 2017) } },
      }),
    ).toBe("3 papers (2011 to 2017) cited by patents, on this topic");
    // Known on topic and none: no line, not the career figure and not a zero.
    expect(translationalFlag({ ...none, translational: { ...record, career, onTopic: {} } })).toBeNull();
    // Topic unknown: the whole career.
    expect(translationalFlag({ ...none, translational: { ...record, career } })).toBe(
      "12 papers (1998 to 2019) cited by patents",
    );
    // Index unknown, nothing loaded, no record.
    expect(translationalFlag({ ...none, translational: record })).toBeNull();
    expect(translationalFlag(none)).toBeNull();
    expect(translationalFlag(null)).toBeNull();
  });

  it("is the Industry row's only flag, and no other purpose's", () => {
    const f = {
      ...none,
      leadershipTitles: ["Chief, Example Division"],
      translational: {
        career: { patents: papers(2, 2010, 2012) },
        technologies: [],
        industryTrials: [],
        industryAgreements: [],
      },
    };
    expect(personFlags(MATCHA_PURPOSES.industry.rowFlags, f, {})).toEqual([
      "2 papers (2010 to 2012) cited by patents",
    ]);
    expect(personFlags(MATCHA_PURPOSES.industry.rowFlags, none, {})).toEqual([]);
    expect(personFlags(MATCHA_PURPOSES.donor.rowFlags, f, {})).toEqual(["Chief, Example Division"]);
    expect(personFlags([], f, {})).toEqual([]);
  });
});

describe("trial and agreement definitions", () => {
  it("names the approved values", () => {
    expect(OPEN_TRIAL_STATUS).toBe("OPEN TO ACCRUAL");
    expect(ENDED_CTGOV_STATUSES).toEqual(["COMPLETED", "TERMINATED", "WITHDRAWN"]);
    expect(INDUSTRY_SPONSOR_CLASS).toBe("industry");
    expect(INDUSTRY_AGREEMENT_INTAKE_TYPES).toEqual(["BioPharma", "Sponsored Research Agreement"]);
  });

  it("counts a trial as open and industry-sponsored only when all three hold", () => {
    const t = { status: "OPEN TO ACCRUAL", ctgovStatus: "RECRUITING", sponsorClass: "industry" };
    expect(isOpenIndustryTrial(t)).toBe(true);
    // ClinicalTrials.gov not read: the institution's status stands.
    expect(isOpenIndustryTrial({ ...t, ctgovStatus: null })).toBe(true);
    for (const ctgovStatus of ["COMPLETED", "TERMINATED", "WITHDRAWN"]) {
      expect(isOpenIndustryTrial({ ...t, ctgovStatus })).toBe(false);
    }
    expect(isOpenIndustryTrial({ ...t, status: "CLOSED TO ACCRUAL" })).toBe(false);
    expect(isOpenIndustryTrial({ ...t, status: null })).toBe(false);
    expect(isOpenIndustryTrial({ ...t, sponsorClass: "nih" })).toBe(false);
    expect(isOpenIndustryTrial({ ...t, sponsorClass: null })).toBe(false);
  });
});

type Body = {
  size: number;
  query: { bool: { filter: object[] } };
  aggs: { byCwid: { terms: object; aggs: Record<string, { filter: object; aggs: object }> } };
};

describe("citedPapersQuery", () => {
  it("asks once for papers a patent or a trial cites, bucketed by the pool's people", () => {
    const q = citedPapersQuery(["aaa1001", "bbb2002"], []);
    expect(q.index).toBe("scholars-publications");
    const body = q.body as Body;
    expect(body.size).toBe(0);
    expect(body.query.bool.filter).toEqual([
      { terms: { wcmAuthorCwids: ["aaa1001", "bbb2002"] } },
      {
        bool: {
          should: [
            { range: { patentFamilyCount: { gte: 1 } } },
            { range: { trialCount: { gte: 1 } } },
          ],
          minimum_should_match: 1,
        },
      },
    ]);
    expect(body.aggs.byCwid.terms).toEqual({
      field: "wcmAuthorCwids",
      size: 2,
      include: ["aaa1001", "bbb2002"],
    });
  });

  it("asks for counts and years only unless the papers are asked for", () => {
    const { aggs } = (citedPapersQuery(["aaa1001", "bbb2002"], ["D000001"]).body as Body).aggs
      .byCwid;
    expect(Object.keys(aggs)).toHaveLength(4);
    for (const s of Object.values(aggs)) {
      expect(s.aggs).toEqual({
        fromYear: { min: { field: "year" } },
        toYear: { max: { field: "year" } },
      });
    }
  });

  it("slices the whole career only when there are no descriptors", () => {
    const { aggs } = (citedPapersQuery(["aaa1001"], [], true).body as Body).aggs.byCwid;
    expect(Object.keys(aggs)).toEqual(["patents", "trials"]);
    // Papers are counted (the slice's doc count); the patent count is never summed.
    expect(aggs.patents).toEqual({
      filter: { bool: { filter: [{ range: { patentFamilyCount: { gte: 1 } } }] } },
      aggs: {
        fromYear: { min: { field: "year" } },
        toYear: { max: { field: "year" } },
        papers: {
          top_hits: {
            size: CITED_PAPERS_LISTED,
            sort: [{ year: { order: "desc" } }],
            _source: ["pmid", "title", "year"],
          },
        },
      },
    });
    expect(JSON.stringify(aggs)).not.toContain('"sum"');
  });

  it("adds the on-topic slices, filtered by the descriptors, in the same query", () => {
    const { aggs } = (citedPapersQuery(["aaa1001"], ["D000001", "D000002"]).body as Body).aggs
      .byCwid;
    expect(Object.keys(aggs)).toEqual(["patents", "patentsOnTopic", "trials", "trialsOnTopic"]);
    expect(aggs.trialsOnTopic.filter).toEqual({
      bool: {
        filter: [
          { range: { trialCount: { gte: 1 } } },
          { terms: { meshDescriptorUi: ["D000001", "D000002"] } },
        ],
      },
    });
  });
});

const hit = (pmid: string, title: string, year: number) => ({ _source: { pmid, title, year } });
const sliceAgg = (hits: ReturnType<typeof hit>[], from: number | null, to: number | null) => ({
  doc_count: hits.length,
  fromYear: { value: from },
  toYear: { value: to },
  papers: { hits: { hits } },
});
const EMPTY = sliceAgg([], null, null);
const RESPONSE = {
  body: {
    aggregations: {
      byCwid: {
        buckets: [
          {
            key: "aaa1001",
            doc_count: 3,
            patents: sliceAgg(
              [hit("300", "A later paper", 2017), hit("100", "An example paper", 2011)],
              2011,
              2017,
            ),
            patentsOnTopic: sliceAgg([hit("300", "A later paper", 2017)], 2017, 2017),
            trials: sliceAgg([hit("200", "A trial-cited paper", 2015)], 2015, 2015),
            trialsOnTopic: EMPTY,
          },
        ],
      },
    },
  },
};

describe("loadCitedPapers", () => {
  it("reads each slice as a paper count, the papers' years and the papers", async () => {
    const search = vi.fn(async () => RESPONSE);
    const out = await loadCitedPapers(["aaa1001", "bbb2002"], ["D000001"], true, search);
    expect(search).toHaveBeenCalledOnce();
    // A short transport timeout and no retry: a slow index reads as unknown in seconds.
    expect(search.mock.calls[0]).toEqual([
      citedPapersQuery(["aaa1001", "bbb2002"], ["D000001"], true),
      TRANSPORT_OPTS,
    ]);
    expect(TRANSPORT_OPTS).toEqual({ requestTimeout: 5000, maxRetries: 0 });
    expect(out!.get("aaa1001")).toEqual({
      career: {
        patents: {
          count: 2,
          fromYear: 2011,
          toYear: 2017,
          papers: [
            { pmid: "300", title: "A later paper", year: 2017 },
            { pmid: "100", title: "An example paper", year: 2011 },
          ],
        },
        trials: {
          count: 1,
          fromYear: 2015,
          toYear: 2015,
          papers: [{ pmid: "200", title: "A trial-cited paper", year: 2015 }],
        },
      },
      // An empty slice is left out, never written as a zero.
      onTopic: {
        patents: {
          count: 1,
          fromYear: 2017,
          toYear: 2017,
          papers: [{ pmid: "300", title: "A later paper", year: 2017 }],
        },
      },
    });
    // No bucket: no entry.
    expect(out!.has("bbb2002")).toBe(false);
  });

  it("has no on-topic slices when no descriptors were given", async () => {
    const out = await loadCitedPapers(["aaa1001"], [], false, async () => RESPONSE);
    expect(out!.get("aaa1001")!.onTopic).toBeUndefined();
    // Papers not asked for: the count and years, no list.
    expect(out!.get("aaa1001")!.career.patents).toEqual({ count: 2, fromYear: 2011, toYear: 2017 });
  });

  it("drops a slice whose papers carry no year, since a count never shows without years", async () => {
    const out = await loadCitedPapers(["aaa1001"], [], false, async () => ({
      body: {
        aggregations: {
          byCwid: {
            buckets: [
              {
                key: "aaa1001",
                patents: { ...sliceAgg([hit("1", "t", 0)], null, null), doc_count: 1 },
                trials: EMPTY,
              },
            ],
          },
        },
      },
    }));
    expect(out!.get("aaa1001")).toEqual({ career: {} });
  });

  it("is unknown (null), not empty, when the query fails; and asks nothing for no people", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(
      await loadCitedPapers(["aaa1001"], [], false, async () => {
        throw new Error("index down");
      }),
    ).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
    const search = vi.fn();
    expect((await loadCitedPapers([], ["D000001"], false, search))!.size).toBe(0);
    expect(search).not.toHaveBeenCalled();
  });
});

const BOTH_D1 = new Map([
  ["aaa1001", ["D000001"]],
  ["bbb2002", ["D000001"]],
]);

describe("loadTranslationalRecords", () => {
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
    sponsorClass: "industry",
    ...over,
  });
  beforeEach(() => {
    vi.clearAllMocks();
    mockSearch.mockResolvedValue(RESPONSE);
    read.scholarTechnology.findMany.mockResolvedValue([
      { cwid: "aaa1001", title: "An example assay", url: "https://example.org/t/1", patentStatus: "Issued" },
      { cwid: "bbb2002", title: "A hidden one", url: "https://example.org/t/2", patentStatus: null },
    ]);
    read.personClinicalTrial.findMany.mockResolvedValue([
      { cwid: "aaa1001", protocolNumber: "P1", trial: trial() },
      // The same registered trial under a second protocol: listed once.
      { cwid: "aaa1001", protocolNumber: "P2", trial: trial() },
      // ClinicalTrials.gov says it ended.
      { cwid: "aaa1001", protocolNumber: "P3", trial: trial({ nctNumber: "NCT00000003", ctgovStatus: "COMPLETED" }) },
      { cwid: "bbb2002", protocolNumber: "P4", trial: trial({ nctNumber: null }) },
    ]);
    read.grant.findMany.mockResolvedValue([
      {
        cwid: "aaa1001",
        externalId: "g1",
        title: "An example research agreement",
        funder: "Sample Devices",
        role: "PI",
        startDate: new Date("2023-07-01"),
        endDate: new Date("2026-06-30"),
      },
      {
        cwid: "aaa1001",
        externalId: "g2",
        title: "Not this person's",
        funder: "Example Bio",
        role: "Co-I",
        startDate: new Date("2020-01-01"),
        endDate: new Date("2020-12-31"),
      },
      {
        cwid: "bbb2002",
        externalId: "g3",
        title: "A hidden agreement",
        funder: "Example Bio",
        role: "PI",
        startDate: new Date("2020-01-01"),
        endDate: new Date("2021-12-31"),
      },
    ]);
    read.fieldOverride.findMany.mockResolvedValue([
      { entityId: "bbb2002", fieldName: "hideTechnologies" },
      { entityId: "bbb2002", fieldName: "hideFunding" },
    ]);
    read.suppression.findMany.mockResolvedValue([{ entityId: "g2" }]);
  });

  it("reads each table once for everyone, with the approved definitions in the queries", async () => {
    await loadTranslationalRecords(["aaa1001", "bbb2002", "aaa1001"], BOTH_D1);
    expect(mockSearch).toHaveBeenCalledOnce();
    expect(mockSearch.mock.calls[0][1]).toEqual(TRANSPORT_OPTS);
    for (const m of [read.scholarTechnology, read.personClinicalTrial, read.grant, read.fieldOverride]) {
      expect(m.findMany).toHaveBeenCalledOnce();
    }
    expect(read.personClinicalTrial.findMany.mock.calls[0][0].where).toEqual({
      cwid: { in: ["aaa1001", "bbb2002"] },
      role: "Principal Investigator",
      trial: { sponsorClass: "industry", status: "OPEN TO ACCRUAL" },
    });
    expect(read.grant.findMany.mock.calls[0][0].where).toEqual({
      cwid: { in: ["aaa1001", "bbb2002"] },
      intakeType: { in: ["BioPharma", "Sponsored Research Agreement"] },
    });
  });

  it("builds each record, leaving out hidden sections and suppressed grants", async () => {
    const out = await loadTranslationalRecords(["aaa1001", "bbb2002"], BOTH_D1);
    const a = out.get("aaa1001")!;
    expect(a.career!.patents!.count).toBe(2);
    expect(a.onTopic!.patents!.count).toBe(1);
    expect(a.onTopic!.trials).toBeUndefined();
    expect(a.technologies).toEqual([
      { title: "An example assay", url: "https://example.org/t/1", patentStatus: "Issued" },
    ]);
    expect(a.industryTrials).toEqual([{
        title: "An example device trial",
        nctNumber: "NCT00000001",
        shortTitle: "Example Stent in Example Disease",
        phase: "Phase 2",
        status: "Recruiting",
        startYear: 2023,
        sponsor: "Example Devices Inc",
      }]);
    expect(a.industryAgreements).toEqual([
      {
        title: "An example research agreement",
        funder: "Sample Devices",
        role: "PI",
        startYear: 2023,
        endYear: 2026,
      },
    ]);
    // No cited papers: known and empty. Technologies and funding hidden on the profile.
    expect(out.get("bbb2002")).toEqual({
      career: {},
      onTopic: {},
      technologies: [],
      industryTrials: [
        expect.objectContaining({ title: "An example device trial", nctNumber: null }),
      ],
      industryAgreements: [],
    });
  });

  it("counts each person on topic under their own descriptors only, one query per set", async () => {
    const own = new Map([
      ["aaa1001", ["D000002", "D000001"]],
      ["bbb2002", ["D015415"]],
      ["ccc3003", ["D000001", "D000002"]],
    ]);
    const out = await loadTranslationalRecords(["aaa1001", "bbb2002", "ccc3003", "ddd4004"], own);
    const queries = mockSearch.mock.calls.map(([q]) => q);
    // aaa1001 and ccc3003 share a set (order does not matter); ddd4004 has none.
    expect(queries).toHaveLength(3);
    expect(queries).toContainEqual(
      citedPapersQuery(["aaa1001", "ccc3003"], ["D000001", "D000002"]),
    );
    expect(queries).toContainEqual(citedPapersQuery(["bbb2002"], ["D015415"]));
    expect(queries).toContainEqual(citedPapersQuery(["ddd4004"], []));
    // A bucket answered for someone outside the query's group is never taken.
    expect(out.get("aaa1001")!.onTopic!.patents!.count).toBe(1);
    expect(out.get("bbb2002")!.onTopic).toEqual({});
    expect(Object.hasOwn(out.get("ddd4004")!, "onTopic")).toBe(false);
    expect(out.get("ddd4004")!.career).toEqual({});
  });

  it("no descriptors: on topic is absent (unknown), the career stays", async () => {
    const a = (await loadTranslationalRecords(["aaa1001"])).get("aaa1001")!;
    expect(Object.hasOwn(a, "onTopic")).toBe(false);
    expect(a.career!.patents!.count).toBe(2);
  });

  it("index down: both are absent (unknown), and the database facts still load", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockSearch.mockRejectedValue(new Error("index down"));
    const a = (await loadTranslationalRecords(["aaa1001"], BOTH_D1)).get("aaa1001")!;
    warn.mockRestore();
    expect(Object.hasOwn(a, "career")).toBe(false);
    expect(Object.hasOwn(a, "onTopic")).toBe(false);
    expect(a.technologies).toHaveLength(1);
    expect(a.industryTrials).toHaveLength(1);
  });
});
