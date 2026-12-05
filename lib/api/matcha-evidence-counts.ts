/**
 * Per-row on-topic evidence counts for Matcha ("4 grants · 6 trials · 31 pubs").
 *
 * DEFINITION. An item is on topic when it is tagged under ANY concept of the request: its MeSH
 * descriptor UIs intersect the union of every concept cluster's descendant UIs. Each item counts
 * ONCE per scholar, however many concepts it matches. The dedupe is by document identity in the
 * index the type lives in, which is one document per item:
 *   - pubs:   `scholars-publications`, one doc per PMID, author field `wcmAuthorCwids`
 *   - grants: `scholars-funding`, one doc per project (`projectId`), field `wcmInvestigatorCwids`
 *   - trials: `scholars-trials`, one doc per institutional protocol, field `piCwids`. The same NCT
 *             id can sit on more than one protocol, so trials are counted by DISTINCT `nctNumber`
 *             (a trial with no NCT id carries no MeSH and cannot match).
 * One query per type with a single `terms` filter over the UNION of UIs means a document tagged
 * under two concepts is one hit, so it is one count. Never a per-concept sum.
 *
 * READ-ONLY. Three aggregations over the fused pool, after ranking is done. Nothing here feeds
 * `fusedScore`, the order, or which candidates are returned.
 *
 * FAIL-SOFT, per type. A type whose query fails is UNKNOWN, not zero: it is left out of the
 * counts, and no candidate gets the keyword-only flag (that flag claims every type is zero).
 */
import { FUNDING_INDEX, PUBLICATIONS_INDEX, TRIALS_INDEX, searchClient } from "@/lib/search";
import type { MatchaContribution, MatchaEvidenceCounts } from "@/lib/api/matcha-contract";

export type EvidenceCountType = keyof MatchaEvidenceCounts;

type SearchFn = (req: { index: string; body: object }) => Promise<unknown>;

const TYPES: readonly EvidenceCountType[] = ["pubs", "grants", "trials"];

// A function, not a module-level table: suites that mock `@/lib/search` without these
// constants must still be able to import the spine.
function source(type: EvidenceCountType): { index: string; cwidField: string; distinct?: string } {
  switch (type) {
    case "pubs":
      return { index: PUBLICATIONS_INDEX, cwidField: "wcmAuthorCwids" };
    case "grants":
      return { index: FUNDING_INDEX, cwidField: "wcmInvestigatorCwids" };
    case "trials":
      return { index: TRIALS_INDEX, cwidField: "piCwids", distinct: "nctNumber" };
  }
}

/** The request's on-topic descriptor set: the deduped union of every concept's UIs. */
export function onTopicDescriptorUnion(perConcept: readonly (readonly string[])[]): string[] {
  return [...new Set(perConcept.flat())].sort();
}

/** One count query: items tagged under ANY of `uis` with any of `cwids` on them, bucketed by
 *  scholar. `include` pins the buckets to the pool so co-authors outside it cannot crowd it. */
export function onTopicCountQuery(
  type: EvidenceCountType,
  uis: readonly string[],
  cwids: readonly string[],
): { index: string; body: object } {
  const src = source(type);
  return {
    index: src.index,
    body: {
      size: 0,
      query: {
        bool: {
          filter: [
            { terms: { meshDescriptorUi: [...uis] } },
            { terms: { [src.cwidField]: [...cwids] } },
          ],
        },
      },
      aggs: {
        byCwid: {
          terms: { field: src.cwidField, size: cwids.length, include: [...cwids] },
          ...(src.distinct
            ? {
                aggs: {
                  distinct: {
                    // Exact below the threshold; a scholar never PIs anywhere near 3,000 trials.
                    cardinality: { field: src.distinct, precision_threshold: 3000 },
                  },
                },
              }
            : {}),
          // Pubs: the newest on-topic paper's year, on the same buckets (no extra round trip).
          ...(type === "pubs" ? { aggs: { latestYear: { max: { field: "year" } } } } : {}),
        },
      },
    },
  };
}

type Bucket = {
  key: string;
  doc_count: number;
  distinct?: { value: number };
  latestYear?: { value: number | null };
};

/** Per type, the cwids with at least one on-topic item, or `null` when the type's query failed
 *  (unknown). `latestYear`: per cwid, the year of the newest on-topic pub (absent = unknown). */
export type OnTopicCounts = Record<EvidenceCountType, Map<string, number> | null> & {
  latestYear?: Map<string, number>;
};

/**
 * On-topic item counts per cwid, per type, for the pool. A type maps to `null` when its query
 * failed (unknown); otherwise to a map holding only the cwids with at least one item.
 */
export async function loadOnTopicEvidenceCounts(
  uis: readonly string[],
  cwids: readonly string[],
  search: SearchFn = (req) => searchClient().search(req),
): Promise<OnTopicCounts> {
  const latestYear = new Map<string, number>();
  const results = await Promise.all(
    TYPES.map(async (type) => {
      if (uis.length === 0 || cwids.length === 0) return [type, new Map()] as const;
      try {
        const resp = (await search(onTopicCountQuery(type, uis, cwids))) as {
          body?: { aggregations?: { byCwid?: { buckets?: Bucket[] } } };
        };
        const buckets = resp.body?.aggregations?.byCwid?.buckets ?? [];
        const counts = new Map<string, number>();
        for (const b of buckets) {
          const n = source(type).distinct ? (b.distinct?.value ?? 0) : b.doc_count;
          if (n > 0) counts.set(b.key, n);
          const year = b.latestYear?.value;
          if (type === "pubs" && n > 0 && typeof year === "number" && Number.isFinite(year)) {
            latestYear.set(b.key, Math.round(year));
          }
        }
        return [type, counts] as const;
      } catch (err) {
        console.warn(
          `[matcha] on-topic ${type} counts unavailable: ${err instanceof Error ? err.message : String(err)}`,
        );
        return [type, null] as const;
      }
    }),
  );
  return { ...(Object.fromEntries(results) as OnTopicCounts), latestYear };
}

/**
 * The wire fields for one candidate.
 *  - `evidenceCounts` when any KNOWN type has items; zero types are omitted.
 *  - `latestOnTopicYear` with them, when the newest on-topic pub's year is known.
 *  - `keywordMentionOnly` when every type is known and zero, no concept matched them by a
 *    structured signal, and at least one matched by keyword.
 *  - Neither otherwise (absent renders nothing).
 */
export function evidenceCountFields(
  cwid: string,
  counts: OnTopicCounts,
  contributions: readonly MatchaContribution[],
): {
  evidenceCounts?: MatchaEvidenceCounts;
  keywordMentionOnly?: true;
  latestOnTopicYear?: number;
} {
  const out: MatchaEvidenceCounts = {};
  for (const type of TYPES) {
    const n = counts[type]?.get(cwid);
    if (n) out[type] = n;
  }
  const year = counts.latestYear?.get(cwid);
  if (Object.keys(out).length > 0) {
    return { evidenceCounts: out, ...(year != null ? { latestOnTopicYear: year } : {}) };
  }
  const allKnown = TYPES.every((t) => counts[t] != null);
  const keywordOnly =
    allKnown &&
    contributions.some((c) => c.match === "keyword") &&
    !contributions.some((c) => c.match === "tagged");
  return keywordOnly ? { keywordMentionOnly: true } : {};
}
