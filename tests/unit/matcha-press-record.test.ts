/**
 * Matcha Press comment's record:
 *  - the loader (`loadPressRecords`): the newest on-topic paper under each person's own
 *    descriptors, papers cited in guidelines, and (for the open person) the clips, honoring the
 *    profile's news hide; fail-soft on the index;
 *  - the row flag, the copy list's hook line.
 * Mocks the DB and the index. Names are invented.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { read } = vi.hoisted(() => ({
  read: {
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

import { copyListText } from "@/components/edit/matcha-panel";
import {
  PRESS_CITED_KINDS,
  citedPapersQuery,
  loadPressRecords,
  newestOnTopicQuery,
} from "@/lib/api/matcha-translational-record";
import {
  newestPaperLine,
  personFlags,
  pressGuidelineFlag,
  type MatchaPersonFacts,
} from "@/lib/edit/matcha-person-facts";
import { MATCHA_PURPOSES } from "@/lib/edit/matcha-purposes";

const none: MatchaPersonFacts = {
  leadershipTitles: [],
  namedProfessorship: null,
  honors: [],
  seesPatients: false,
};
const slice = (count: number, from: number, to: number) => ({
  doc_count: count,
  fromYear: { value: from },
  toYear: { value: to },
});

describe("Press record display", () => {
  it("flags papers cited in guidelines, years first, on topic when known, never a zero", () => {
    const g = { guidelines: { count: 2, fromYear: 2015, toYear: 2018 } };
    expect(pressGuidelineFlag({ ...none, pressRecord: { onTopic: g, career: g } })).toBe(
      "2 papers (2015 to 2018) cited in guidelines, on this topic",
    );
    expect(pressGuidelineFlag({ ...none, pressRecord: { career: g } })).toBe(
      "2 papers (2015 to 2018) cited in guidelines",
    );
    // On topic known and empty: no career fallback, and no zero.
    expect(pressGuidelineFlag({ ...none, pressRecord: { onTopic: {}, career: g } })).toBeNull();
    expect(pressGuidelineFlag(none)).toBeNull();
  });

  it("is a Press row flag after the on-topic year and times quoted", () => {
    const f: MatchaPersonFacts = {
      ...none,
      timesQuoted: 2,
      pressRecord: { career: { guidelines: { count: 1, fromYear: 2020, toYear: 2020 } } },
    };
    expect(personFlags(MATCHA_PURPOSES.press.rowFlags, f, { latestOnTopicYear: 2025 })).toEqual([
      "Published on this in 2025",
      "Quoted 2 times since Sep 2026",
      "1 paper (2020) cited in guidelines",
    ]);
    expect(personFlags(MATCHA_PURPOSES.donor.rowFlags, f, {})).toEqual([]);
  });

  it("writes the newest paper as a plain-text hook line in the copy list", () => {
    const f: MatchaPersonFacts = {
      ...none,
      pressRecord: {
        newestOnTopicPaper: { pmid: "12345678", title: "Example <i>in vivo</i> study", year: 2025 },
      },
    };
    const hook = newestPaperLine(f);
    expect(hook).toBe(
      "Newest paper on this: Example in vivo study (2025) https://pubmed.ncbi.nlm.nih.gov/12345678/",
    );
    expect(newestPaperLine(none)).toBeNull();
    expect(
      copyListText([
        { name: "Jane Doe, MD", titleLine: "Professor", hook, summary: "Studies examples." },
        { name: "John Roe", hook: null },
      ]),
    ).toBe(`Jane Doe, MD\nProfessor\n${hook}\nStudies examples.\n\nJohn Roe`);
  });
});

describe("loadPressRecords", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSearch.mockImplementation(async (req: { body: { aggs: { byCwid: { aggs: object } } } }) =>
      "newest" in req.body.aggs.byCwid.aggs
        ? {
            body: {
              aggregations: {
                byCwid: {
                  buckets: [
                    {
                      key: "aaa1001",
                      newest: {
                        hits: { hits: [{ _source: { pmid: 111, title: "Newest", year: 2026 } }] },
                      },
                    },
                  ],
                },
              },
            },
          }
        : {
            body: {
              aggregations: {
                byCwid: {
                  buckets: [
                    {
                      key: "aaa1001",
                      guidelines: slice(4, 2009, 2021),
                      guidelinesOnTopic: slice(1, 2019, 2019),
                    },
                  ],
                },
              },
            },
          },
    );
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
        publishedAt: null,
      },
      {
        cwid: "bbb2002",
        title: "A hidden clip",
        url: "https://example.org/n/3",
        outlet: "Example Daily",
        publishedAt: null,
      },
    ]);
    read.fieldOverride.findMany.mockResolvedValue([{ entityId: "bbb2002" }]);
  });

  it("reads guidelines and the newest paper per descriptor set; no clips for a whole run", async () => {
    const uis = new Map([["aaa1001", ["D000002", "D000001"]]]);
    const out = await loadPressRecords(["aaa1001", "bbb2002"], uis);
    const queries = mockSearch.mock.calls.map(([q]) => q);
    expect(queries).toContainEqual(
      citedPapersQuery(["aaa1001"], ["D000001", "D000002"], false, PRESS_CITED_KINDS),
    );
    // Only the person with descriptors gets a newest-paper query.
    expect(queries).toContainEqual(newestOnTopicQuery(["aaa1001"], ["D000001", "D000002"]));
    expect(queries.filter((q) => "newest" in q.body.aggs.byCwid.aggs)).toHaveLength(1);
    expect(read.newsMention.findMany).not.toHaveBeenCalled();
    expect(out.get("aaa1001")).toEqual({
      newestOnTopicPaper: { pmid: "111", title: "Newest", year: 2026 },
      career: { guidelines: { count: 4, fromYear: 2009, toYear: 2021 } },
      onTopic: { guidelines: { count: 1, fromYear: 2019, toYear: 2019 } },
    });
    // No descriptors: on topic and the newest paper are unknown.
    expect(out.get("bbb2002")).toEqual({ career: {} });
  });

  it("lists every clip for the open person, honoring the profile's news hide", async () => {
    const out = await loadPressRecords(["aaa1001", "bbb2002"], new Map(), true);
    expect(read.newsMention.findMany.mock.calls[0][0].where).toEqual({
      cwid: { in: ["aaa1001", "bbb2002"] },
      outlet: { not: null },
      status: "published",
      showOnProfile: true,
      duplicateOf: null,
    });
    expect(out.get("aaa1001")?.clips).toEqual([
      { title: "A newer clip", url: "https://example.org/n/2", outlet: "Example News", year: 2026 },
      {
        title: "An older clip",
        url: "https://example.org/n/1",
        outlet: "Example News",
        year: null,
      },
    ]);
    expect(out.get("bbb2002")?.clips).toEqual([]);
  });

  it("index down: the newest paper and the cited papers are unknown, not zero", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockSearch.mockRejectedValue(new Error("index down"));
    const a = (await loadPressRecords(["aaa1001"], new Map([["aaa1001", ["D000001"]]]))).get(
      "aaa1001",
    )!;
    warn.mockRestore();
    expect(a).toEqual({});
  });
});
