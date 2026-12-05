import { describe, expect, it } from "vitest";
import {
  evidenceCountFields,
  loadOnTopicEvidenceCounts,
  onTopicDescriptorUnion,
} from "@/lib/api/matcha-evidence-counts";
import {
  evidenceCountsLabel,
  evidenceCountsScope,
  type MatchaCandidate,
  type MatchaConcept,
} from "@/lib/api/matcha-contract";
import { FUNDING_INDEX, PUBLICATIONS_INDEX, TRIALS_INDEX } from "@/lib/search";

type Doc = Record<string, string | string[] | number | null>;

/** A tiny in-memory stand-in for the count query: `bool.filter` of `terms` clauses, then a
 *  `terms` agg on the cwid field (with `include`) and an optional `cardinality` or `max` sub-agg.
 *  Enough to show what one document matching two concepts does to the count. */
function fakeSearch(docsByIndex: Record<string, Doc[]>) {
  return async ({ index, body }: { index: string; body: object }) => {
    const b = body as {
      query: { bool: { filter: { terms: Record<string, string[]> }[] } };
      aggs: {
        byCwid: {
          terms: { field: string; include: string[] };
          aggs?: {
            distinct?: { cardinality: { field: string } };
            latestYear?: { max: { field: string } };
          };
        };
      };
    };
    const values = (d: Doc, f: string) =>
      [d[f]].flat().filter((v): v is string => typeof v === "string");
    const hits = (docsByIndex[index] ?? []).filter((d) =>
      b.query.bool.filter.every(({ terms }) => {
        const [field, wanted] = Object.entries(terms)[0];
        return values(d, field).some((v) => wanted.includes(v));
      }),
    );
    const agg = b.aggs.byCwid;
    const buckets = agg.terms.include.flatMap((cwid) => {
      const mine = hits.filter((d) => values(d, agg.terms.field).includes(cwid));
      if (mine.length === 0) return [];
      const distinctField = agg.aggs?.distinct?.cardinality.field;
      const maxField = agg.aggs?.latestYear?.max.field;
      const nums = maxField
        ? mine.map((d) => d[maxField]).filter((v): v is number => typeof v === "number")
        : [];
      return [
        {
          key: cwid,
          doc_count: mine.length,
          ...(distinctField
            ? { distinct: { value: new Set(mine.flatMap((d) => values(d, distinctField))).size } }
            : {}),
          ...(maxField ? { latestYear: { value: nums.length ? Math.max(...nums) : null } } : {}),
        },
      ];
    });
    return { body: { aggregations: { byCwid: { buckets } } } };
  };
}

describe("on-topic evidence counts", () => {
  // Concept A resolves to D001, concept B to D002 (with D001 as a shared descendant).
  const uis = onTopicDescriptorUnion([["D001"], ["D002", "D001"]]);

  it("counts an item matching two concepts once, per type, and trials by distinct NCT id", async () => {
    const counts = await loadOnTopicEvidenceCounts(
      uis,
      ["aaa0001", "bbb0002"],
      fakeSearch({
        [PUBLICATIONS_INDEX]: [
          // Tagged under BOTH concepts: one pub, not two.
          { pmid: "1", meshDescriptorUi: ["D001", "D002"], wcmAuthorCwids: ["aaa0001"] },
          { pmid: "2", meshDescriptorUi: ["D002"], wcmAuthorCwids: ["aaa0001", "bbb0002"] },
          { pmid: "3", meshDescriptorUi: ["D999"], wcmAuthorCwids: ["aaa0001"] }, // off topic
        ],
        [FUNDING_INDEX]: [
          {
            projectId: "G1",
            meshDescriptorUi: ["D001", "D002"],
            wcmInvestigatorCwids: ["aaa0001"],
          },
        ],
        [TRIALS_INDEX]: [
          // One NCT registered under two institutional protocols: one trial.
          {
            trialId: "P1",
            nctNumber: "NCT00000001",
            meshDescriptorUi: ["D001"],
            piCwids: ["aaa0001"],
          },
          {
            trialId: "P2",
            nctNumber: "NCT00000001",
            meshDescriptorUi: ["D002"],
            piCwids: ["aaa0001"],
          },
        ],
      }),
    );
    expect(uis).toEqual(["D001", "D002"]);
    expect(evidenceCountFields("aaa0001", counts, [])).toEqual({
      evidenceCounts: { pubs: 2, grants: 1, trials: 1 },
    });
    expect(evidenceCountFields("bbb0002", counts, [])).toEqual({ evidenceCounts: { pubs: 1 } });
  });

  it("carries the newest on-topic pub's year, and none when it is unknown", async () => {
    const counts = await loadOnTopicEvidenceCounts(
      uis,
      ["aaa0001", "bbb0002"],
      fakeSearch({
        [PUBLICATIONS_INDEX]: [
          { pmid: "1", meshDescriptorUi: ["D001"], wcmAuthorCwids: ["aaa0001"], year: 2019 },
          { pmid: "2", meshDescriptorUi: ["D002"], wcmAuthorCwids: ["aaa0001"], year: 2024 },
          // Newer, but off topic: not the on-topic year.
          { pmid: "3", meshDescriptorUi: ["D999"], wcmAuthorCwids: ["aaa0001"], year: 2026 },
          { pmid: "4", meshDescriptorUi: ["D001"], wcmAuthorCwids: ["bbb0002"], year: null },
        ],
      }),
    );
    expect(evidenceCountFields("aaa0001", counts, [])).toEqual({
      evidenceCounts: { pubs: 2 },
      latestOnTopicYear: 2024,
    });
    expect(evidenceCountFields("bbb0002", counts, [])).toEqual({ evidenceCounts: { pubs: 1 } });
  });

  it("flags keyword-only matches, but only when every count is known", async () => {
    const keywordOnly = [
      { term: "a", rank: 4, match: "keyword" as const },
      { term: "b", rank: 9 },
    ];
    const known = await loadOnTopicEvidenceCounts(uis, ["ccc0003"], fakeSearch({}));
    expect(evidenceCountFields("ccc0003", known, keywordOnly)).toEqual({
      keywordMentionOnly: true,
    });
    // A structured match anywhere means it is not keyword-only.
    expect(
      evidenceCountFields("ccc0003", known, [
        ...keywordOnly,
        { term: "c", rank: 2, match: "tagged" },
      ]),
    ).toEqual({});
    // A failed query is unknown, not zero: no flag.
    const failed = { ...known, trials: null };
    expect(evidenceCountFields("ccc0003", failed, keywordOnly)).toEqual({});
  });

  it("labels the row, omitting zero types, and says nothing for a stored run without the fields", () => {
    const base = { cwid: "x", contributions: [] } as unknown as MatchaCandidate;
    expect(
      evidenceCountsLabel({ ...base, evidenceCounts: { pubs: 31, trials: 6, grants: 4 } }),
    ).toBe("4 grants · 6 trials · 31 pubs");
    expect(evidenceCountsLabel({ ...base, evidenceCounts: { pubs: 1 } })).toBe("1 pub");
    expect(evidenceCountsLabel({ ...base, keywordMentionOnly: true })).toBe("Keyword mention only");
    expect(evidenceCountsLabel(base)).toBeNull();
  });
});

describe("evidenceCountsScope", () => {
  const concept = (term: string, centrality: number, tagged: boolean) =>
    ({
      kind: "concept",
      term,
      members: [term],
      centrality,
      weightFactor: 1,
      ...(tagged ? { meshConfidence: "exact" } : {}),
    }) as MatchaConcept;

  it("names the one concept the counts are tagged under", () => {
    expect(
      evidenceCountsScope([concept("HIV infection", 1, true), concept("HIV cure", 0.6, false)]),
    ).toEqual({ topics: ["HIV infection"] });
  });

  it("drops the line when every counted concept is weighted out", () => {
    expect(
      evidenceCountsScope([concept("HIV infection", 0, true), concept("HIV cure", 1, false)]),
    ).toBeNull();
  });

  it("lists the counted topics heaviest first", () => {
    expect(
      evidenceCountsScope([concept("gene editing", 0, true), concept("HIV infection", 1, true)])
        ?.topics,
    ).toEqual(["HIV infection", "gene editing"]);
  });
});
