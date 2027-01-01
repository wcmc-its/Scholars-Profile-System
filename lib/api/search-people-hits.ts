/**
 * People search, result shaping (#4151). Turns an OpenSearch response, plus what
 * `lib/api/search.ts` looked up about its hits, into a {@link PeopleSearchResult}. No I/O.
 *
 * What a card may claim about a match: docs/search-relevance-contract.md § Layer 3.
 */
import { headshotUrl } from "@/lib/headshot";
import type { MatchaToolFact } from "@/lib/edit/matcha-person-facts";
import { computeMatchProvenance, type MatchProvenance } from "@/lib/api/match-provenance";
import { clinicalMeshMatch, type ClinicalAnchor } from "@/lib/clinical-mesh-anchors";
import {
  selectEvidence,
  selectEvidenceLines,
  refineExemplarTools,
  clinicalExactMatch,
  clinicalExpertiseMatch,
  AREAS_CAP,
  type SelectEvidenceInput,
} from "@/lib/api/result-evidence";
import { LEXICAL_ADMIT_CLAUSE, type PeopleSearchPlan } from "@/lib/api/search-people-query";
import type { PeopleSearchResult, RepresentativePub } from "@/lib/api/search";

/** One raw hit from the people index, as far as the mapper below reads it. */
export type RawPeopleHit = {
  _score?: number; // #1329 — surfaced raw onto PeopleHit.relevanceScore.
  // #1952 — carries LEXICAL_ADMIT_CLAUSE / MESH_ADMIT_CLAUSE when the concept
  // escalation fired. Absent on every non-escalated search (nothing is named).
  matched_queries?: string[];
  _source: {
    cwid: string;
    slug: string;
    preferredName: string;
    primaryTitle: string | null;
    primaryDepartment: string | null;
    deptName: string | null;
    divisionName: string | null;
    primaryOrgCode?: string;
    personType: string | null;
    publicationCount: number;
    grantCount: number;
    hasActiveGrants: boolean;
    /** Directory-photo verdict (etl/headshot); absent on docs indexed before
     *  the field existed, null when never probed. */
    hasHeadshot?: boolean | null;
    // Issue #688 — descriptor UIs the scholar is tagged with (omit-on-empty
    // in the ETL). Read only for the match-provenance path; the field is
    // already in `_source` (no `_source` include-list trims it).
    publicationMeshUi?: string[];
    // #1959 — the descriptors the people-doc min-evidence gate dropped from the
    // field above, narrowed to ancestors of a surviving one. Present only when a
    // descriptor with descendants resolved (added to `_source` above) AND the
    // index has been rebuilt since the field shipped; `alsoParent` degrades to
    // the gated-only answer while it is absent.
    publicationMeshUiBelowThreshold?: string[];
    // #824 follow-up — space-joined topic SLUGS (e.g. "single_cell_spatial_biology
    // cell_molecular_biology"). Present only when the match-aware snippet flag
    // is on (added to `_source` above); drives the topic-reason match and the
    // humanized-areas fallback.
    areasOfInterest?: string;
    // People-tab "concepts" hint — the scholar's top MeSH descriptors (with
    // ui, for deep-linking) by publication frequency. Present only when
    // SEARCH_PEOPLE_CONCEPT_HINT is on (added to `_source` above); drives the
    // `concepts` evidence tail. The string[] arm tolerates a not-yet-reindexed
    // index (old label-only docs) during the reindex window — coerced below.
    topMeshTerms?: Array<{ ui: string | null; label: string }> | string[];
    // Search reason-from-doc — per-concept distinct-pub counts
    // ({ [conceptDescriptorUi]: distinctPubs }). Present only when the flag is
    // on AND a concept resolved (added to `_source` above). The tagged reason
    // count is `meshSubtreeCounts[resolvedConceptUi] ?? 0`; a not-yet-reindexed
    // doc lacks the field and degrades to 0 (concept fallback), never a 500.
    meshSubtreeCounts?: Record<string, number>;
    // #1366 — precomputed method reason-line count. `methodFamilyCounts[familyLabel]`
    // = distinct method-tagged pub count, read O(1). Requested only when this
    // call builds the reason lines (added to `_source` above); a
    // not-yet-reindexed doc lacks it → no count, never a 500. The research-area
    // sibling this used to sit beside (`areaCounts`) is gone from this type —
    // #2071 (E1b) replaced it with the query-time `areaCountsByCwid`.
    methodFamilyCounts?: Record<string, number>;
    trialMesh?: Array<{ ui: string[] }>;
    // POPS clinical specialty set + board-cert-only subset (omit-on-empty in
    // the ETL). Present only when SEARCH_PEOPLE_CLINICAL_FN is on (added to
    // `_source` above); feed `clinicalExactMatch` for the `clinical:exact`
    // reason. A not-yet-reindexed doc lacks them → no clinical reason, never a 500.
    clinicalSpecialties?: string[];
    clinicalBoardSet?: string[];
    // #1367 Gap 2 — raw POPS `problem_procedure` strings, present only when
    // SEARCH_PEOPLE_CLINICAL_FN is on (added to `_source` above); feed
    // `clinicalExpertiseMatch` for the clinical-expertise fold-in. A not-yet-
    // reindexed doc lacks it → no expertise clause, never a 500.
    clinicalExpertise?: string[];
    // #1836 — per-specialty disease anchors, present only when
    // SEARCH_PEOPLE_CLINICAL_MESH_ANCHOR is on (added to `_source` above); feed
    // `clinicalMeshMatch` for the disease-subtree clinical reason. A not-yet-
    // reindexed doc lacks them → no mesh clinical reason, never a 500.
    clinicalAnchors?: ClinicalAnchor[];
    // #1367 Gap 1 — the clinical evidence line's on-topic pub count (per
    // specialty, keyed the same as `clinicalAnchors`) + its eligible-pool
    // denominator, present only when SEARCH_PEOPLE_CLINICAL_FN is on (added to
    // `_source` above). DISPLAY-ONLY — feeds the `count`/`eligiblePubCount` on
    // the `clinical` evidence variant, never the count-gated precedence logic.
    // A not-yet-reindexed doc lacks them → the label renders exactly as before
    // (no count clause), never a 500.
    clinicalOnTopicCounts?: Record<string, number>;
    meshTaggedPubCount?: number;
    // D1 (sponsor recency) — the scholar's most-recent pub date (ISO), present only when
    // `includeMostRecentPub` added it to the include-list above. Derived from
    // `dateAddedToEntrez`, so it is the display-honest recency max (excludes retractions /
    // hidden / dark pmids), not a raw MAX(pub.year).
    mostRecentPubDate?: string | null;
    // Sponsor last-name sort — the ETL surname key, present only when `includeLastName` added it
    // to the include-list above. A not-yet-reindexed doc lacks it → the hit carries null, never a
    // 500; a consumer sorting on it must decide where absent lands rather than assume a name.
    lastNameSort?: string | null;
  };
  highlight?: Record<string, string[]>;
};
type Bucket = { key: string; doc_count: number };

/** The people-index response to `buildPeopleSearchBody`. */
export type RawPeopleResponse = {
  hits: { hits: RawPeopleHit[]; total: { value: number } };
  aggregations?: {
    deptDivs?: { keys: { buckets: Bucket[] } };
    personTypes?: { keys: { buckets: Bucket[] } };
    activityHasGrants?: { doc_count: number };
    activityRecentPub?: { doc_count: number };
    piNone?: { doc_count: number };
    piAny?: { doc_count: number };
    piActive?: { doc_count: number };
    piMulti?: { doc_count: number };
    // #2300 — present only when SEARCH_PEOPLE_CLINICAL_RANK_FACETS is on.
    isClinicalTrue?: { doc_count: number };
    isClinicalFalse?: { doc_count: number };
    professorialRanks?: { keys: { buckets: Bucket[] } };
    // #2306 — present only when SEARCH_PEOPLE_ESI_FACET is on.
    earlyStageInvestigatorTrue?: { doc_count: number };
    earlyStageInvestigatorFalse?: { doc_count: number };
    // Present only when SEARCH_PEOPLE_INSTITUTION_FACET is on.
    institutions?: { keys: { buckets: Bucket[] } };
    // Present only when SEARCH_PEOPLE_RESEARCH_TYPE_FACET is on.
    researchTypes?: {
      keys: {
        buckets: Array<
          Bucket & { physician?: { doc_count: number }; other?: { doc_count: number } }
        >;
      };
    };
    attributionMatch?: { doc_count: number };
  };
};

/** What one scholar's matching publications add up to. Years: absent means UNKNOWN. */
export type ReasonCounts = {
  tagged: number;
  mention: number;
  taggedLatest?: number;
  mentionLatest?: number;
  /** Two-concept: the scholar's count under the SECONDARY descriptor (doc path only). */
  taggedSecondary?: number;
};

/** Everything about the page's hits that is not in the response itself. The caller loads it. */
export type PeopleHitLookups = {
  /** Descriptor UI → name, for `provenanceOf(plan)`. */
  provenanceLabels: Map<string, string>;
  reasonCounts: Map<string, ReasonCounts>;
  reasonReps: Map<string, { tagged?: RepresentativePub[]; mention?: RepresentativePub[] }>;
  methodReasonByCwid: Map<string, { family: string; rawTools: unknown }>;
  methodPubCountByCwid: Map<string, number>;
  toolReasonByCwid: Map<string, MatchaToolFact>;
  matchedTopicSlugs: Set<string>;
  topicLabelByMatchedSlug: Map<string, string>;
  topicLabelBySlug: Map<string, string>;
  areaCountsByCwid: Map<string, Record<string, number>>;
  grantMatchByCwid: Map<string, { count: number; taggedCount: number; indexedCount: number }>;
};

/**
 * Search reason-from-doc — the doc-sourced TAGGED count. Reads the resolved root
 * concept's precomputed distinct-pub count out of a people hit's
 * `_source.meshSubtreeCounts` map (an O(1) lookup that replaces the
 * publications-index `tagged` filter agg). Returns 0 when the field is absent
 * (a not-yet-reindexed doc) or the concept isn't present — so the per-hit reason
 * degrades to the concept fallback, never to a wrong/throwing count.
 *
 * INTENTIONAL DIVERGENCE (NOT byte-identical to the legacy agg): the doc count is
 * the EXACT full-subtree count. The legacy `tagged` agg filters on
 * `meshResolution.descendantUis`, which `computeDescendants` truncates at
 * DESCENDANT_HARD_CAP (200) for runtime cost. So for broad concepts with >200
 * descendants (e.g. Neoplasms), the legacy agg UNDERCOUNTS — it only sees the
 * first 200 descendants — while this lookup reflects the whole subtree (the
 * builder folds every pub up its full, uncapped ancestor chain). The doc count is
 * therefore ≥ the legacy capped count and is the correct value; precompute removes
 * the reason the cap existed. The change is flag-gated (`SEARCH_PEOPLE_REASON_FROM_DOC`)
 * and reversible. See tests/unit/search-people-reason-from-doc.test.ts.
 */
export function taggedCountFromDoc(
  meshSubtreeCounts: Record<string, number> | undefined,
  resolvedConceptUi: string,
): number {
  if (!meshSubtreeCounts || resolvedConceptUi.length === 0) return 0;
  const n = meshSubtreeCounts[resolvedConceptUi];
  return typeof n === "number" && n > 0 ? n : 0;
}

/**
 * Concept-depth re-order (`SEARCH_CONCEPT_DEPTH`). BM25 length normalization lets
 * one mention in a short profile outrank sustained tagged work; nothing in the
 * score measures how much of a scholar's output is ON the concept. This re-sorts
 * the retrieved page by `_score × (1 + α·ln(1 + tagged))`, where `tagged` is the
 * people-doc's own `meshSubtreeCounts[ui]`. Stable: ties keep retrieval order.
 * Pure — unit-tested directly.
 *
 * ponytail: re-orders only WITHIN the retrieved page (the field is mapped
 * `enabled:false`, so OpenSearch can't score on it). Fine for the spine, which
 * fetches its whole 100-deep pool in one page; a paged caller would get a
 * per-page re-order. Upgrade path: index a numeric per-concept field and move
 * the factor into the function_score.
 */
export function reorderByConceptDepth<
  T extends { _score?: number | null; _source: { meshSubtreeCounts?: Record<string, number> } },
>(hits: T[], resolvedConceptUi: string, alpha: number): T[] {
  if (!(alpha > 0) || resolvedConceptUi.length === 0) return hits;
  const depth = (h: T) =>
    (h._score ?? 0) *
    (1 + alpha * Math.log1p(taggedCountFromDoc(h._source.meshSubtreeCounts, resolvedConceptUi)));
  return hits
    .map((h, i) => ({ h, i, d: depth(h) }))
    .sort((a, b) => b.d - a.d || a.i - b.i)
    .map((x) => x.h);
}

/**
 * #824 follow-up — sentence-case a snake_case topic/area slug for the humanized
 * research-areas fallback. Splits on "_", joins with spaces, upper-cases only the
 * first letter of the whole string (sentence case, matching the mockup's
 * "Metabolic & endocrine disease"). `"single_cell_spatial_biology"` →
 * `"Single cell spatial biology"`; `""` → `""`. Used only when no real
 * `Topic.label` is known for the slug.
 */
export function humanizeAreaSlug(slug: string): string {
  const words = slug.split("_").filter(Boolean).join(" ");
  if (!words) return "";
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Which of the scholar's OWN areas do we name as the one the query matched?
 *
 * The rule used to be "the first one that intersects the matched set" — i.e. the
 * scholar's own list order decided it. That order is not evidence of anything, and on a
 * broad query where several of a scholar's areas intersect, it picks arbitrarily.
 * Measured on staging for `cancer`: a hematopathologist with 219 of 347 publications
 * tagged under Neoplasms (descendants: Leukemia, Lymphoma, Hodgkin Disease) was credited
 * with `Breast Cancer`, because `breast_cancer` happens to lead their `areasOfInterest`
 * string and carries `areaCounts.breast_cancer = 1`. Their `hematology` count is 21.
 * The card named a one-paper area as the reason for a match built on twenty-one.
 *
 * So: among the intersecting areas, take the one the scholar has the MOST publications
 * in. `>` is deliberately strict, which makes the scholar's own order the tie-break and
 * makes the degradation exact — no matching `areaCounts` entry (nobody on the page has a
 * resolved topic yet, or #2071 hasn't run), every candidate scores 0, and the first
 * intersecting slug wins, which is the old behavior byte-for-byte. That is why this needs
 * no flag.
 *
 * Contract: docs/search-relevance-contract.md § Layer 3, rule E1. This closed the
 * SELECTION half. #2071 (E1b) closed the other half — `areaCounts` is now resolved
 * query-time (`areaCountsByCwid` in `searchPeople`, scoped to the topics the query
 * resolved to) rather than read from the index-time `_source` total.
 */
export function pickMatchedAreaIndex(
  slugs: readonly string[],
  matchedSlugs: ReadonlySet<string>,
  areaCounts: Record<string, number> | undefined,
): number {
  let best = -1;
  let bestCount = -1;
  for (let i = 0; i < slugs.length; i++) {
    const slug = slugs[i]!;
    if (!matchedSlugs.has(slug)) continue;
    const n = areaCounts?.[slug] ?? 0;
    if (n > bestCount) {
      best = i;
      bestCount = n;
    }
  }
  return best;
}

/** Which descriptor subtree a hit's match is explained against, and whether it is at all. */
export function provenanceOf(plan: PeopleSearchPlan) {
  const { opts, applyTopicTemplate, meshDescendantUis } = plan;
  // Issue #688 — narrower-term match provenance (always on; #1440 retired the
  // `SEARCH_PEOPLE_MATCH_PROVENANCE` lever). Attaches when the topic template
  // ran against a resolved descriptor with at least one descendant, and we have
  // the descriptor's display name to frame the "… narrower term of {name}"
  // string. Labels for the whole descendant set are resolved once, then
  // intersected per hit by `computeMatchProvenance`.
  //
  // #1977 — the provenance reads `meshProvenanceUis` when the caller distinguishes
  // it: the wording must be computed against ONE descriptor's subtree, even when the
  // boost above ranks on a wider union. Defaults to the boost set, so every
  // single-descriptor caller is unchanged.
  // The GATE deliberately still reads `meshDescendantUis`. Narrowing it to the
  // provenance set would also suppress the `concept` variant for a cluster whose
  // representative happens to be a leaf — an explanation that is correct and that the
  // union has nothing to do with. Only the descendant NAMING was wrong, so only the
  // set handed to `computeMatchProvenance` moves.
  const provenanceUis = opts.meshProvenanceUis ?? meshDescendantUis;
  const provenanceOn =
    applyTopicTemplate &&
    meshDescendantUis.length > 1 &&
    (opts.meshDescriptorName?.length ?? 0) > 0;
  // Labels are loaded for `provenanceUis`, not the boost set: only these UIs can ever be named, so resolving
  // them for a cluster union would be wasted lookups. Output-identical either way —
  // `computeMatchProvenance` reads the map only for UIs it already matched — so this is
  // a cost choice with no test that can distinguish it.
  const provenanceParent = opts.meshDescriptorName ?? "";
  return { provenanceUis, provenanceOn, provenanceParent };
}

/** Reads a scholar's counts with the `tagged` claim withheld where concept scope would reject it. */
function gatedReasonCounts(
  plan: PeopleSearchPlan,
  hits: RawPeopleHit[],
  reasonCounts: Map<string, ReasonCounts>,
  conceptEscalated: boolean,
) {
  const { meshDescendantUis } = plan;
  // #1952 — the label must not claim a concept match that `match=concept` rejects.
  // The concept-scope gate (`buildPredicate`) filters on `publicationMeshUi`, which the ETL keeps only
  // for a descriptor on >= 2 pubs or on a first/last-author pub
  // (lib/search-index-docs.ts, the min-evidence gate). NEITHER tagged-count source
  // applies that test — the doc count reads the threshold-free `meshSubtreeCounts`
  // and the agg counts raw pubs — so one middle-author paper counts for the label
  // and not for the filter, and the same scholar reads "1 of 415 publications
  // tagged X" in `expanded` while `match=concept` hides them entirely.
  //
  // DELIBERATELY UNSCOPED. The filter runs only under `concept`, but the label is
  // gated in EVERY scope — the cross-scope contradiction IS the bug. `exact` is
  // inert (`meshDescendantUis` empty ⇒ the short-circuit below, and tagged is
  // already 0 there: the sub-agg is omitted and the doc path is disabled).
  //
  // NARROWER THAN THE FILTER IN ONE CASE, on purpose: under #921's grant axis the
  // gate is a `should` that also admits grant-matched cwids. Those
  // are not gated in here, so a grant-admitted scholar can lose a sub-threshold pub
  // label. That only ever under-claims, never over-claims.
  //
  // Gated at the READ, not the write, so `zeroTaggedCwids` (`loadReasonCounts`) is still computed
  // from the ungated counts. Zeroing at the write would push gated-out cwids into
  // the mention fallback and fire a publications-index agg on searches that
  // previously issued none — breaking the invariant stated there —
  // and would churn `reasonAggKey`, which is built from that varying cwid subset.
  // The trade: a gated-out scholar shows no mention line either, and falls to
  // clinical/bio/topic/concepts evidence instead.
  //
  // The concept set is `lexical-must ∩ publicationMeshUi`, so BOTH halves are
  // tested. Testing only the tag left a residual: under #726's escalate-on-sparse
  // admission a scholar with NO lexical match is admitted on the tag alone, passes
  // the tag test (they really do carry it), and keeps the label — while
  // `match=concept`, which never relaxes the lexical clause, excludes them. Those
  // admits score in a deliberate sub-BM25 band, so they cluster at the ranking
  // tail; measured on `climate`, 13 of 50.
  const conceptUiSet = new Set(meshDescendantUis);
  const isLexicalAdmit = (h: RawPeopleHit) => {
    if (!conceptEscalated) return true; // nothing named ⇒ every hit is a lexical hit
    const names = h.matched_queries ?? [];
    // msm:1 over two NAMED arms ⇒ an admitted hit always matched a named clause.
    // An empty list therefore means named-query reporting did not survive the
    // outer function_score wrapper, not that the hit is a mesh-only admit. Fail
    // open: keep today's behaviour rather than zero every tagged label.
    if (names.length === 0) return true;
    return names.includes(LEXICAL_ADMIT_CLAUSE);
  };
  const conceptTagged = new Set<string>(
    conceptUiSet.size === 0
      ? hits.map((h) => h._source.cwid)
      : hits
          .filter(
            (h) =>
              isLexicalAdmit(h) &&
              (h._source.publicationMeshUi ?? []).some((ui) => conceptUiSet.has(ui)),
          )
          .map((h) => h._source.cwid),
  );
  // The lexical-half failures only: admitted on the concept tag alone (#726), and
  // really carrying it. A scholar failing the TAG half (ETL min-evidence) stays
  // withheld outright, as #1952 intends.
  const tagOnlyAdmits = new Set<string>(
    conceptUiSet.size === 0
      ? []
      : hits
          .filter(
            (h) =>
              !isLexicalAdmit(h) &&
              (h._source.publicationMeshUi ?? []).some((ui) => conceptUiSet.has(ui)),
          )
          .map((h) => h._source.cwid),
  );
  return (cwid: string): (ReasonCounts & { withheldTagged?: number }) | undefined => {
    const c = reasonCounts.get(cwid);
    // Zeroing the tagged count also drops `taggedLatest` — a year for a withheld
    // count would describe publications the card never claims. The mention side is
    // untouched.
    // `withheldTagged` keeps the real count for the evidence builder, which shows it
    // as a related-concept line rather than the strong `tagged` claim. Without it a
    // synonym query (tylenol → Acetaminophen), whose hits are ALL mesh-only admits,
    // left every card on "no specific match".
    return c && !conceptTagged.has(cwid)
      ? {
          tagged: 0,
          mention: c.mention,
          mentionLatest: c.mentionLatest,
          ...(tagOnlyAdmits.has(cwid) ? { withheldTagged: c.tagged } : {}),
        }
      : c;
  };
}

/** Per-hit evidence: gathers a scholar's signals for `selectEvidenceLines`. */
function evidenceInputBuilder(
  plan: PeopleSearchPlan,
  hits: RawPeopleHit[],
  lookups: PeopleHitLookups,
  conceptEscalated: boolean,
) {
  const {
    opts,
    contentQuery,
    conceptHint,
    clinicalReasonOn,
    clinicalReasonThresholds,
    clinicalMeshOn,
    clinicalMeshClosure,
  } = plan;
  const {
    reasonCounts,
    reasonReps,
    methodReasonByCwid,
    toolReasonByCwid,
    matchedTopicSlugs,
    topicLabelByMatchedSlug,
    topicLabelBySlug,
  } = lookups;
  const { provenanceParent } = provenanceOf(plan);
  const countsFor = gatedReasonCounts(plan, hits, reasonCounts, conceptEscalated);

  // #824 follow-up Phase 1 — the ResultEvidence redesign. Resolves the per-hit
  // method/topic/pub/concept signals and hands them to the one precedence
  // function (`selectEvidenceLines`) so priority lives in exactly one place.
  // Keyed `hl` (NOT a flattened highlight list)
  // is required so name vs affiliation can be told apart (handoff Edge G).
  return (
    cwid: string,
    areasOfInterest: string | undefined,
    pubCount: number,
    prov: MatchProvenance | undefined,
    hl: Record<string, string[]> | undefined,
    topMeshTerms: Array<{ ui: string | null; label: string }> | string[] | undefined,
    clinicalSpecialties: string[] | undefined,
    clinicalBoardSet: string[] | undefined,
    // #1836 — per-specialty disease anchors for the `clinicalMeshMatch` fallback.
    clinicalAnchors: ClinicalAnchor[] | undefined,
    // #1367 Gap 1 — doc-precomputed on-topic pub counts (keyed by specialty,
    // same keys as `clinicalAnchors`) + the eligible-pool denominator.
    // DISPLAY-ONLY — never read by the clinical:exact-vs-tagged precedence gate.
    clinicalOnTopicCounts: Record<string, number> | undefined,
    meshTaggedPubCount: number | undefined,
    // #1367 Gap 2 — raw POPS `problem_procedure` strings, run through
    // `clinicalExpertiseMatch` below for the clinical-expertise fold-in.
    clinicalExpertise: string[] | undefined,
    // #1366 — doc-precomputed reason-line counts (O(1) lookups, no agg). Keyed by
    // `familyLabel`. Only read by the stacked-lines path.
    methodFamilyCounts: Record<string, number> | undefined,
    // #2071 (E1b) — keyed by parent-topic slug, but UNLIKE `methodFamilyCounts`
    // this is resolved query-time (`areaCountsByCwid` above), not read from a
    // doc field — the index-time `areaCounts` total was the open half of E1.
    areaCounts: Record<string, number> | undefined,
  ): SelectEvidenceInput => {
    const hasProvenance = prov != null;
    // #1366 — clamp a doc-precomputed/query-time count to the scholar total;
    // drop 0/absent (no matching rows → no count → no prefix, gracefully).
    const countOf = (n: number | undefined): number | undefined =>
      n && n > 0 ? Math.min(n, pubCount) : undefined;
    const m = methodReasonByCwid.get(cwid);
    let topic: { label: string; id: string; count?: number } | undefined;
    if (matchedTopicSlugs.size > 0 && areasOfInterest) {
      const areaSlugs = areasOfInterest.trim().split(/\s+/).filter(Boolean);
      // E1 (selection half) — the BEST-EVIDENCED intersecting area, not the first one in
      // the scholar's own list. See `pickMatchedAreaIndex` for the measurement behind it.
      const hitIndex = pickMatchedAreaIndex(areaSlugs, matchedTopicSlugs, areaCounts);
      const hitSlug = hitIndex >= 0 ? areaSlugs[hitIndex] : undefined;
      // `hitSlug` IS the parent-topic slug (= Topic.id = PublicationTopic
      // .parentTopicId) — carry it as `id` so the hover can resolve the
      // scholar's representative paper in this topic, and as the `areaCounts` key.
      if (hitSlug) {
        const areaCount = countOf(areaCounts?.[hitSlug]);
        topic = {
          label: topicLabelByMatchedSlug.get(hitSlug) ?? hitSlug,
          id: hitSlug,
          ...(areaCount != null ? { count: areaCount } : {}),
        };
      }
    }

    // Publication-evidence parts — tagged and mention split out so the
    // precedence can rank `tagged` above the bio and `mention` below it (handoff
    // §5.0C). Concept is the folded text variant (Case F).
    const counts = countsFor(cwid);
    const reps = reasonReps.get(cwid);
    const pub: NonNullable<Parameters<typeof selectEvidence>[0]["pub"]> = {};
    // `tagged` is only meaningful with a resolved descriptor NAME to show — guard
    // against an empty `provenanceParent` rendering "publications tagged " with a
    // trailing blank (the content-shape relaxation dropped the old name gate).
    // #1350 — the resolved concept term (`provenanceParent`) is split out of `text`
    // into `term` so the renderer can give it a subtle underline; `text` keeps only
    // the prefix. #1355 — a narrower match also carries the descendant term(s) the
    // scholar actually has. `mention` keeps its whole text (the literal is already
    // quoted, not a resolved term).
    const narrowerTerms = prov?.kind === "narrower" ? prov.descendantTerms : undefined;
    // #1955 — travels WITH the terms, on the same object, because the via-line's
    // wording is a function of the pair: the terms say WHICH descendants, this says
    // whether the parent tag is there too, and only the renderer that has both can
    // word the line truthfully. Never re-derived downstream.
    const alsoParent = prov?.kind === "narrower" ? prov.alsoParent : false;
    if (counts && counts.tagged > 0 && provenanceParent.length > 0)
      pub.tagged = {
        // #1960 — the prefix ends "tagged under" because `term` is appended to it by the
        // renderer with a leading space. The count is the folded SUBTREE total
        // (`taggedCountFromDoc`), so naming the bare parent over-claimed which
        // tag the counted publications carry.
        text: `${Math.min(counts.tagged, pubCount)} of ${pubCount} publications tagged under`,
        term: provenanceParent,
        ...(narrowerTerms && narrowerTerms.length > 0
          ? { descendantTerms: narrowerTerms, alsoParent }
          : {}),
        count: Math.min(counts.tagged, pubCount),
        // #2094 — year of the most recent COUNTED publication. Absent ⇒ unknown.
        ...(counts.taggedLatest != null ? { latestYear: counts.taggedLatest } : {}),
        ...(reps?.tagged && reps.tagged.length > 0 ? { pubs: reps.tagged } : {}),
        // Two-concept: the scholar's own count under the second descriptor, so the line
        // names both concepts the ScopeNote says the query matched. Omitted at 0.
        ...(opts.meshSecondary && counts.taggedSecondary
          ? {
              secondary: {
                term: opts.meshSecondary.name,
                count: Math.min(counts.taggedSecondary, pubCount),
              },
            }
          : {}),
      };
    if (counts && counts.mention > 0)
      pub.mention = {
        // #1361 — the literal query term is split out (curly-quoted) as `term` so it
        // renders semibold; the prefix stays normal weight. No underline (that marks
        // a system-expanded concept, which the literal mention is not).
        text: `${Math.min(counts.mention, pubCount)} of ${pubCount} publications mention`,
        term: `“${contentQuery}”`,
        count: Math.min(counts.mention, pubCount),
        // #2094 — see `tagged` above.
        ...(counts.mentionLatest != null ? { latestYear: counts.mentionLatest } : {}),
        ...(reps?.mention && reps.mention.length > 0 ? { pubs: reps.mention } : {}),
      };
    if (counts?.withheldTagged && provenanceParent.length > 0) {
      // Mesh-only admit (#726 escalation) whose `tagged` the #1952 gate withheld:
      // the tag IS why they are listed, so say so, worded as a related concept and
      // carried on the `concept` strength so it never counts as a tagged magnitude.
      const n = Math.min(counts.withheldTagged, pubCount);
      pub.concept = {
        text: `${n} of ${pubCount} publications tagged under related concept`,
        term: provenanceParent,
        ...(narrowerTerms && narrowerTerms.length > 0
          ? { descendantTerms: narrowerTerms, alsoParent }
          : {}),
        ...(reps?.tagged && reps.tagged.length > 0 ? { pubs: reps.tagged } : {}),
      };
    } else if (hasProvenance)
      pub.concept = {
        text: `via related concept`,
        term: provenanceParent,
        ...(narrowerTerms && narrowerTerms.length > 0
          ? { descendantTerms: narrowerTerms, alsoParent }
          : {}),
      };

    // Bounded research-areas hint — score-desc (areasOfInterest is already
    // score-ordered), capped to AREAS_CAP, no `matchedIndex` (always -1 here by
    // construction — handoff §5.0A).
    let areas: { labels: string[]; total: number } | null = null;
    const areaSlugs = (areasOfInterest ?? "").trim().split(/\s+/).filter(Boolean);
    if (areaSlugs.length > 0) {
      const labels = areaSlugs.map((s) => topicLabelBySlug.get(s) ?? humanizeAreaSlug(s));
      areas = { labels: labels.slice(0, AREAS_CAP), total: labels.length };
    }

    // People-tab "concepts" hint — when on, surface the scholar's top MeSH
    // descriptors (already freq-sorted in the index doc) instead of the sparse
    // self-reported areas, and NULL out `areas` so the tail (step 8a > 8b) picks
    // concepts. Off ⇒ `concepts` stays null and `areas` is left untouched, so the
    // tail is byte-identical to today. The FULL set is sent (no cap here) — the
    // client measures the row and folds the overflow into "+N more". Coerces the
    // old label-only `string[]` shape from a not-yet-reindexed index (ui = null →
    // the chip renders as a non-link) so the new app never crashes mid-rollout.
    let concepts: { items: Array<{ label: string; ui: string | null }>; total: number } | null =
      null;
    if (conceptHint) {
      const items = (topMeshTerms ?? [])
        .map((t) => (typeof t === "string" ? { label: t, ui: null } : { label: t.label, ui: t.ui }))
        .filter((t) => t.label.length > 0);
      if (items.length > 0) concepts = { items, total: items.length };
      areas = null;
    }

    // POPS clinical:exact reason (selectEvidence rank 4). Gated on
    // SEARCH_PEOPLE_CLINICAL_FN; off ⇒ the `_source` clinical fields aren't
    // requested and `clinical` stays null, so the evidence is byte-identical.
    // `clinicalExactMatch` returns null for a loose / no-overlap query — those
    // still boost ranking (the function_score) but emit no reason (under-claim
    // rather than mislabel).
    // #1836 — literal specialty-name match first (most specific label); else the
    // MeSH disease-subtree subsumption fallback (a "heart failure" query → a
    // board-certified cardiologist). Both yield the same {specialty, boardCertified}
    // shape, so the evidence renderers are unchanged.
    const specialtyClinical = clinicalReasonOn
      ? (clinicalExactMatch(contentQuery, clinicalSpecialties ?? [], clinicalBoardSet ?? []) ??
        (clinicalMeshOn ? clinicalMeshMatch(clinicalMeshClosure, clinicalAnchors ?? []) : null))
      : null;
    // #1367 Gap 2 — the clinical-expertise fold-in. Same exact-tier test as
    // `clinicalExactMatch`, run against the raw POPS `problem_procedure` strings
    // instead of the specialty set — computed independently of `specialtyClinical`
    // so an expertise match still surfaces even when no specialty matched at all.
    const expertiseMatches = clinicalReasonOn
      ? clinicalExpertiseMatch(contentQuery, clinicalExpertise ?? [])
      : [];
    // Fold `expertiseMatches` onto the specialty match when there is one; when there
    // isn't, still emit a `clinical` object (specialty absent, `boardCertified: false`)
    // rather than drop the signal — there is no other clinical line for it to attach
    // to. `null` only when NEITHER a specialty nor an expertise match fired.
    const clinical: { specialty?: string; boardCertified: boolean; expertise?: string[] } | null =
      specialtyClinical
        ? {
            ...specialtyClinical,
            ...(expertiseMatches.length > 0 ? { expertise: expertiseMatches } : {}),
          }
        : expertiseMatches.length > 0
          ? { boardCertified: false, expertise: expertiseMatches }
          : null;
    // #1367 Gap 1 — DISPLAY-ONLY on-topic pub count for whichever specialty
    // `clinical` resolved to (the exact-match and mesh-match fallback above both
    // yield the same `{specialty, ...}` shape, keyed identically to
    // `clinicalOnTopicCounts` in the ETL). Both count and denominator must be
    // present or neither is attached — a lone numerator with no denominator
    // can't render "N of M". Absent when the specialty has no curated MeSH
    // anchor (under-claim, not mislabel), the doc predates the reindex, or (Gap 2)
    // `clinical` resolved via expertise only and carries no specialty to key on.
    const clinicalOnTopicCount = clinical?.specialty
      ? clinicalOnTopicCounts?.[clinical.specialty]
      : undefined;
    const clinicalWithCount =
      clinical &&
      clinicalOnTopicCount != null &&
      clinicalOnTopicCount > 0 &&
      meshTaggedPubCount != null
        ? { ...clinical, count: clinicalOnTopicCount, eligiblePubCount: meshTaggedPubCount }
        : clinical;

    const methodCount = m ? countOf(methodFamilyCounts?.[m.family]) : undefined;
    const tool = m ? undefined : toolReasonByCwid.get(cwid);
    const toolCount = tool ? countOf(tool.papers) : undefined;
    return {
      nameHighlight: hl?.preferredName?.[0],
      bioHighlight: hl?.overview?.[0],
      method: m
        ? {
            family: m.family,
            tools: refineExemplarTools(m.family, m.rawTools),
            ...(methodCount != null ? { count: methodCount } : {}),
          }
        : tool
          ? // ponytail: a tool rides the method line (family = tool name); expanding it finds
            // no family exemplars and shows the "View their methods & tools" link. Give it
            // its own evidence kind if the tool's papers should open in place.
            { family: tool.name, tools: [], ...(toolCount != null ? { count: toolCount } : {}) }
          : undefined,
      topic,
      pub: Object.keys(pub).length > 0 ? pub : undefined,
      clinical: clinicalWithCount ?? undefined,
      clinicalReasonThresholds,
      // The content query drives the partial-bio-vs-pub.mention precedence split
      // (a subset-only bio highlight loses to publication-mention evidence).
      query: contentQuery,
      areas,
      concepts,
    };
  };
}

/** Facet buckets. An absent agg (flag off, or not requested) reads as zero or empty, never omitted. */
function shapeFacets(
  aggregations: RawPeopleResponse["aggregations"],
): PeopleSearchResult["facets"] {
  return {
    deptDivs: (aggregations?.deptDivs?.keys.buckets ?? [])
      // #1074 — center *programs* don't belong in the global dept/division/
      // center browse facet (that's a center-page concern, #906/#911). The
      // index no longer emits `centerProgram:<code>` keys (search-index-docs),
      // but guard here too so any still-indexed key drops immediately without
      // waiting for a rebuild, and a future regression can't resurface a raw
      // `centerProgram:` bucket.
      .filter((b) => !String(b.key).startsWith("centerProgram:"))
      .map((b) => ({
        value: b.key,
        // Label is resolved server-side in the page (PeopleResults) by
        // joining b.value against Department / Division / Center via
        // Prisma. Returning the raw key as a fallback keeps callers that
        // don't resolve labels (e.g. the analytics log) intelligible.
        label: b.key,
        count: b.doc_count,
      })),
    personTypes: (aggregations?.personTypes?.keys.buckets ?? []).map((b) => ({
      value: b.key,
      count: b.doc_count,
    })),
    activity: {
      hasGrants: aggregations?.activityHasGrants?.doc_count ?? 0,
      recentPub: aggregations?.activityRecentPub?.doc_count ?? 0,
    },
    pi: {
      none: aggregations?.piNone?.doc_count ?? 0,
      any: aggregations?.piAny?.doc_count ?? 0,
      active: aggregations?.piActive?.doc_count ?? 0,
      multi: aggregations?.piMulti?.doc_count ?? 0,
    },
    // #2300 — `0`/`0` (never omitted) while SEARCH_PEOPLE_CLINICAL_RANK_FACETS
    // is off / pre-reindex (the aggs are absent from `aggregations` in
    // that case, so both `?? 0` fall through).
    isClinical: {
      true: aggregations?.isClinicalTrue?.doc_count ?? 0,
      false: aggregations?.isClinicalFalse?.doc_count ?? 0,
    },
    professorialRank: (aggregations?.professorialRanks?.keys.buckets ?? []).map((b) => ({
      value: b.key,
      count: b.doc_count,
    })),
    // #2306 — same absent-agg → `0`/`0` fallback while SEARCH_PEOPLE_ESI_FACET
    // is off / pre-reindex.
    earlyStageInvestigator: {
      true: aggregations?.earlyStageInvestigatorTrue?.doc_count ?? 0,
      false: aggregations?.earlyStageInvestigatorFalse?.doc_count ?? 0,
    },
    // Institution facet — `[]` (never omitted) while
    // SEARCH_PEOPLE_INSTITUTION_FACET is off / pre-reindex (agg absent).
    institutions: (aggregations?.institutions?.keys.buckets ?? []).map((b) => ({
      value: b.key,
      count: b.doc_count,
    })),
    researchTypes: (aggregations?.researchTypes?.keys.buckets ?? []).map((b) => ({
      value: b.key,
      count: b.doc_count,
      ...(b.physician && b.other
        ? { physician: b.physician.doc_count, other: b.other.doc_count }
        : {}),
    })),
  };
}

/** A result with no hits: a count-only search, or a topic page nobody matches. */
export function emptyPeopleResult(plan: PeopleSearchPlan, total: number): PeopleSearchResult {
  return {
    hits: [],
    total,
    page: plan.page,
    pageSize: plan.effectivePageSize,
    queryShape: plan.queryShape,
    // The attribution boost was never evaluated.
    attributionBoostFired: null,
    facets: shapeFacets(undefined),
  };
}

/** The response as the page and API read it: hits in order with their evidence, totals, facets. */
export function shapePeopleResult(
  plan: PeopleSearchPlan,
  r: RawPeopleResponse,
  lookups: PeopleHitLookups,
  conceptEscalated: boolean,
): PeopleSearchResult {
  const {
    opts,
    page,
    effectivePageSize,
    includeLastName,
    resolvedConceptUi,
    conceptDepthAlpha,
    applyTopicTemplate,
    meshDescendantUis,
    queryShape,
    trialEvidenceOn,
  } = plan;
  const { provenanceLabels, methodPubCountByCwid, areaCountsByCwid, grantMatchByCwid } = lookups;
  const { provenanceUis, provenanceOn, provenanceParent } = provenanceOf(plan);
  const buildHitEvidenceInput = evidenceInputBuilder(plan, r.hits.hits, lookups, conceptEscalated);

  // Issue #310 / SPEC §9 — null unless the caller opted into telemetry
  // (#1414(a) `includeAttributionTelemetry`) AND the topic template ran against
  // a resolved descriptor; otherwise true iff at least one scored doc carried a
  // descendant UI (the agg counts the function_score's attribution scope).
  const attributionBoostFired =
    opts.includeAttributionTelemetry && applyTopicTemplate && meshDescendantUis.length > 0
      ? (r.aggregations?.attributionMatch?.doc_count ?? 0) > 0
      : null;

  return {
    hits: reorderByConceptDepth(r.hits.hits, resolvedConceptUi, conceptDepthAlpha).map((h) => {
      const hl = h.highlight;
      // `prov` feeds the per-row evidence (`buildHitEvidenceInput`, concept
      // fallback); it is not surfaced as a hit field of its own.
      const prov = provenanceOn
        ? computeMatchProvenance({
            publicationMeshUi: h._source.publicationMeshUi,
            belowThresholdMeshUi: h._source.publicationMeshUiBelowThreshold,
            // #1977 — ONE descriptor's subtree, never the boost's cluster union.
            descendantUis: provenanceUis,
            parentTerm: provenanceParent,
            labels: provenanceLabels,
          })
        : undefined;
      return {
        // #1329 — raw OpenSearch relevance, surfaced for downstream weighting.
        relevanceScore: h._score ?? undefined,
        cwid: h._source.cwid,
        slug: h._source.slug,
        preferredName: h._source.preferredName,
        primaryTitle: h._source.primaryTitle,
        primaryDepartment: h._source.primaryDepartment,
        deptName: h._source.deptName ?? h._source.primaryDepartment,
        divisionName: h._source.divisionName,
        primaryOrgCode: h._source.primaryOrgCode ?? null,
        roleCategory: h._source.personType,
        pubCount: h._source.publicationCount,
        // The method line's honest denominator. Emitted ONLY when the union was
        // computable (see `methodIndexedPubCounts`), so a hit whose method families
        // predate the `pmids` backfill carries no field and the card prints the count
        // with no share rather than a share against the wrong pool.
        ...(() => {
          const n = methodPubCountByCwid.get(h._source.cwid);
          return n != null ? { methodPubCount: n } : {};
        })(),
        // Clinical research — the scholar's PI trials tagged within the resolved concept
        // (SEARCH_PEOPLE_TRIAL_EVIDENCE). Omitted when zero or no concept resolved.
        ...(() => {
          if (!trialEvidenceOn || meshDescendantUis.length === 0) return {};
          const want = new Set(meshDescendantUis);
          const n = (h._source.trialMesh ?? []).filter((t) => t.ui.some((u) => want.has(u))).length;
          return n > 0 ? { trialMatchCount: n } : {};
        })(),
        grantCount: h._source.grantCount,
        hasActiveGrants: h._source.hasActiveGrants,
        // #1412 — eager Funding-row count/strength from the page-level agg above.
        // Emitted only for a scholar with ≥1 matching grant.
        ...(() => {
          const gm = grantMatchByCwid.get(h._source.cwid);
          return gm && gm.count > 0
            ? {
                grantMatchCount: gm.count,
                grantMatchTaggedCount: gm.taggedCount,
                grantIndexedCount: gm.indexedCount,
              }
            : {};
        })(),
        // D1 (sponsor recency) — the most-recent publication YEAR, derived from the projected
        // `mostRecentPubDate`. Emitted only when the field was requested + is parseable, so the
        // flag-off / no-date response stays byte-identical to today.
        ...(() => {
          const d = h._source.mostRecentPubDate;
          const y = d ? new Date(d).getUTCFullYear() : NaN;
          return Number.isFinite(y) ? { mostRecentYear: y } : {};
        })(),
        // Sponsor last-name sort — the ETL surname key. Gated on the ASK, not on the value: a
        // caller that asked gets the key either way, null when the doc predates the field, so a
        // sort can place absent deliberately instead of inferring it from an absent key. Callers
        // that didn't ask keep today's byte-identical hit.
        ...(includeLastName ? { lastNameSort: h._source.lastNameSort ?? null } : {}),
        identityImageEndpoint: headshotUrl(h._source.cwid, h._source.hasHeadshot),
        // #1366 — the stacked, counted evidence lines; the card renders them
        // via `<EvidenceLine>`.
        evidenceLines: selectEvidenceLines(
          buildHitEvidenceInput(
            h._source.cwid,
            h._source.areasOfInterest,
            h._source.publicationCount,
            prov,
            hl,
            h._source.topMeshTerms,
            h._source.clinicalSpecialties,
            h._source.clinicalBoardSet,
            h._source.clinicalAnchors,
            h._source.clinicalOnTopicCounts,
            h._source.meshTaggedPubCount,
            h._source.clinicalExpertise,
            h._source.methodFamilyCounts,
            // #2071 (E1b) — query-time, not `h._source.areaCounts` (the
            // index-time total the issue is closing).
            areaCountsByCwid.get(h._source.cwid),
          ),
        ),
      };
    }),
    total: r.hits.total.value,
    page,
    pageSize: effectivePageSize,
    queryShape,
    attributionBoostFired,
    facets: shapeFacets(r.aggregations),
  };
}
