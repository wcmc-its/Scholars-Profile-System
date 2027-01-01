/**
 * People search, query construction (#4151). Turns {@link searchPeople}'s options into
 * OpenSearch request bodies without a client or a database: `planPeopleSearch` decides,
 * the caller runs the lookups the plan asks for, and the `build*Body` functions assemble.
 *
 * Flags are read here, at call time. Ranking rules: docs/search-relevance-contract.md.
 */
import {
  MESH_ADMIT_WEIGHT,
  MESH_ATTRIBUTION_WEIGHT,
  MESH_MIN_MATCHED_FORM_LEN,
  PEOPLE_ABSTRACTS_BOOST,
  PEOPLE_METHOD_CONTEXT_BOOST,
  PEOPLE_TOPIC_METHOD_CONTEXT_BOOST,
  PEOPLE_DEPT_LEADERSHIP_CHAIR_WEIGHT,
  PEOPLE_DEPT_LEADERSHIP_CHIEF_WEIGHT,
  PEOPLE_FULL_TIME_FACULTY_PERSON_TYPE,
  PEOPLE_HIGH_EVIDENCE_FIELD_BOOSTS,
  PEOPLE_METHOD_FAMILY_TAG_WEIGHT,
  PEOPLE_PROMINENCE_BASE_WEIGHT,
  PEOPLE_PROMINENCE_FACULTY_WEIGHT,
  PEOPLE_PROMINENCE_GRANT_WEIGHT,
  PEOPLE_PROMINENCE_PUBCOUNT_FACTOR,
  PEOPLE_PROMINENCE_PUBCOUNT_BANDS,
  AREA_BOOST_W_HI,
  AREA_BOOST_W_MID,
  AREA_BOOST_W_LO,
  AREA_BOOST_GRADED_BANDS,
  AREA_BOOST_HI_FRAC,
  AREA_BOOST_MID_FRAC,
  PEOPLE_RESTRUCTURED_MSM,
  PEOPLE_TOPIC_ABSTRACTS_BOOST,
  PEOPLE_TOPIC_HIGH_EVIDENCE_FIELD_BOOSTS,
  type MeshMatchTier,
} from "@/lib/search";
import {
  resolvePeopleConceptGrantAxis,
  resolvePeopleConceptPrecount,
  resolvePeopleMethodFamilyBoost,
  resolvePeopleMethodToolsWeight,
  resolvePeopleMethodToolsPhrase,
  resolveSearchPeopleTrialEvidence,
  resolveSearchPeopleTrialMeshWeight,
  resolvePeopleMethodFamilyTier,
  resolvePeopleMethodContextBoost,
  resolvePeopleTopicPhraseBoost,
  resolveAreaBoostWeights,
  resolveSearchPeopleAreaBoostGraded,
  resolveSearchPeopleClinicalFn,
  resolveSearchPeopleClinicalFnWeight,
  resolveSearchPeopleClinicalMeshAnchor,
  resolveSearchPeopleClinicalRankFacets,
  resolveSearchPeopleClinicalReasonThresholds,
  resolveSearchPeopleConceptHint,
  resolveSearchPeopleEsiFacet,
  resolveSearchPeopleInstitutionFacet,
  resolveSearchPeopleResearchTypeFacet,
  resolveSearchPeopleResearchTypeNested,
  resolveSearchPeoplePubCountDampen,
  type PeoplePubCountDampenMode,
  type Scope,
} from "@/lib/api/search-flags";
import { collapseResearchTypeChildren, parseResearchTypeValue } from "@/lib/research-type";
// Issue #309 / SPEC §6.1.2 — the classifier's shape enum (cwid / name / …),
// distinct from the OS-body `PeopleQueryShape` telemetry label. Aliased
// to keep both names unambiguous within this module.
import type { PeopleQueryShape as PeopleQueryClassification } from "@/lib/api/people-query-shape";
import {
  buildTypoFuzzyClause,
  typoFallbackFields,
  type TypoFallbackMode,
} from "@/lib/api/search-typo-fallback";
import type { PeopleFilters, PeopleQueryShape, PeopleSort, PiFilter } from "@/lib/api/search";

export const PAGE_SIZE = 20;

// #1952 — named-query tags on the two arms of the concept-escalation `should`.
// Read back from each hit's `matched_queries` so the reason gate can tell a
// lexical hit from a mesh-only admit. Exported for the tests that assert the
// emitted query shape.
export const LEXICAL_ADMIT_CLAUSE = "lexicalAdmit";
export const MESH_ADMIT_CLAUSE = "meshAdmit";

export const PI_MIN_FLOOR = 2;
export const PI_MIN_CEILING = 30;

/**
 * People `researchType` filter clause. A bare kind ("lab") matches the kind; a
 * child ("lab:physician" / "lab:other") also requires `isPhysician`. Values
 * are OR'd. Nested off ⇒ children collapse to their parent, so the clause is
 * the plain `terms` shape it was before the children existed.
 */
export function researchTypeFilterClause(
  values: readonly string[] | undefined,
  nested: boolean,
): Record<string, unknown> | null {
  if (!values || values.length === 0) return null;
  const vals = nested ? [...values] : collapseResearchTypeChildren(values);
  const plain: string[] = [];
  const children: Record<string, unknown>[] = [];
  for (const v of vals) {
    const p = parseResearchTypeValue(v);
    if (p?.child) {
      children.push({
        bool: {
          filter: [
            { term: { researchType: p.kind } },
            { term: { isPhysician: p.child === "physician" } },
          ],
        },
      });
    } else {
      plain.push(v);
    }
  }
  if (children.length === 0) return { terms: { researchType: plain } };
  const should = [...(plain.length > 0 ? [{ terms: { researchType: plain } }] : []), ...children];
  return { bool: { should, minimum_should_match: 1 } };
}

// Issue #692 — generic-term demotion. The "discount" boost applied to the full
// query when scoring on the content query: a doc that also contains the removed
// generic terms ranks marginally above one that doesn't, but generics can never
// outweigh content. "Discounted, not ignored."
const GENERIC_DISCOUNT_BOOST = 0.1;

/**
 * Issue #692 §4.2 — gate(content) + discount(full) scoring clause. The content
 * query is the recall/scoring driver (with the caller's msm, if any); the full
 * query rides as a low-boost `should` so generic terms only tie-break. Called
 * ONLY when demoting; off-mode call sites keep their original inline clause, so
 * the default-off body is byte-identical to today's.
 */
export function demoteScoringClause(opts: {
  contentQuery: string;
  fullQuery: string;
  fields: string[];
  type: "best_fields" | "cross_fields";
  msm?: string;
  boost?: number;
}): Record<string, unknown> {
  const mm = (query: string, extra: Record<string, unknown>) => ({
    multi_match: {
      query,
      fields: opts.fields,
      type: opts.type,
      operator: "or",
      ...(opts.msm ? { minimum_should_match: opts.msm } : {}),
      ...extra,
    },
  });
  return {
    bool: {
      must: [mm(opts.contentQuery, opts.boost !== undefined ? { boost: opts.boost } : {})],
      should: [
        {
          multi_match: {
            query: opts.fullQuery,
            fields: opts.fields,
            type: opts.type,
            operator: "or",
            boost: GENERIC_DISCOUNT_BOOST,
          },
        },
      ],
    },
  };
}

/**
 * Research-Area concentration boost clauses (spec §3.2). Buckets the area's ranked
 * scholars (`{cwid, total}`, sorted desc) into 3 tiers by fraction of the top `total`,
 * emitting one `filter`/`weight` clause per non-empty tier for the OUTER prominence
 * `function_score` (additive). Pure — unit-tested directly. Reorder-only: a `filter`
 * clause scores only docs already in the result set.
 *
 * Contract: docs/search-relevance-contract.md § Layer 2, rule O2 — a term must reference
 * what it claims to measure. The emitted clause is a bare `terms: { cwid }` membership
 * filter: it names neither the query nor the resolved descriptor, so whether it credits the
 * QUERIED concept depends entirely on how the caller built `concentration`. See
 * lib/api/area-concentration.ts, which owns that choice.
 */
export function buildAreaBoostFunctions(
  concentration: { cwid: string; total: number }[],
): Record<string, unknown>[] {
  const maxTotal = concentration[0]?.total ?? 0;
  if (maxTotal <= 0) return [];
  const w = resolveAreaBoostWeights({
    hi: AREA_BOOST_W_HI,
    mid: AREA_BOOST_W_MID,
    lo: AREA_BOOST_W_LO,
  });
  // Contract rule O8 — `total` is a real magnitude; three bands throw it away.
  // Graded mode spreads [w.lo, w.hi] over AREA_BOOST_GRADED_BANDS steps of
  // fraction-of-max, so ordering tracks how much on-topic work a scholar has.
  if (resolveSearchPeopleAreaBoostGraded()) {
    return buildGradedAreaBoostFunctions(concentration, maxTotal, w);
  }
  const hi: string[] = [];
  const mid: string[] = [];
  const lo: string[] = [];
  for (const { cwid, total } of concentration) {
    if (total <= 0) continue;
    const frac = total / maxTotal;
    if (frac >= AREA_BOOST_HI_FRAC) hi.push(cwid);
    else if (frac >= AREA_BOOST_MID_FRAC) mid.push(cwid);
    else lo.push(cwid);
  }
  const fns: Record<string, unknown>[] = [];
  if (hi.length && w.hi > 0) fns.push({ filter: { terms: { cwid: hi } }, weight: w.hi });
  if (mid.length && w.mid > 0) fns.push({ filter: { terms: { cwid: mid } }, weight: w.mid });
  if (lo.length && w.lo > 0) fns.push({ filter: { terms: { cwid: lo } }, weight: w.lo });
  return fns;
}

/**
 * Contract rule O8 — the graded arm of `buildAreaBoostFunctions`.
 *
 * Band `i` of `AREA_BOOST_GRADED_BANDS` spans an equal slice of fraction-of-max and
 * carries `w.lo + (w.hi - w.lo) * i/(bands-1)`, so the weight rises with the evidence
 * magnitude instead of stepping three times. `w.mid` is deliberately unused: it is a
 * cut point in the banded scheme, and interpolating through it would make the two modes
 * disagree about what "mid" means for the same scholar.
 *
 * Same clause shape as the banded arm, so this stays reorder-only and needs no reindex.
 * Scholars sharing a band still share a weight — this widens the resolution, it does not
 * make the boost continuous.
 */
function buildGradedAreaBoostFunctions(
  concentration: { cwid: string; total: number }[],
  maxTotal: number,
  w: { hi: number; mid: number; lo: number },
): Record<string, unknown>[] {
  const bands = Math.max(2, AREA_BOOST_GRADED_BANDS);
  const byBand = new Map<number, string[]>();
  for (const { cwid, total } of concentration) {
    if (total <= 0) continue;
    const frac = Math.min(1, total / maxTotal);
    // frac === 1 must land in the top band, not one past it.
    const band = Math.min(bands - 1, Math.floor(frac * bands));
    const list = byBand.get(band);
    if (list) list.push(cwid);
    else byBand.set(band, [cwid]);
  }
  const fns: Record<string, unknown>[] = [];
  // Descending so the strongest evidence emits first, matching the banded arm's order.
  for (const band of [...byBand.keys()].sort((a, b) => b - a)) {
    const weight = w.lo + ((w.hi - w.lo) * band) / (bands - 1);
    if (weight <= 0) continue;
    fns.push({ filter: { terms: { cwid: byBand.get(band) as string[] } }, weight });
  }
  return fns;
}
/** {@link searchPeople}'s options, plus the ones its wrapper sets itself. */
export type SearchPeopleCoreOpts = {
  q: string;
  page?: number;
  sort?: PeopleSort;
  /**
   * #2215 — opt in to the typo-tolerant zero-result fallback (see
   * {@link searchPeople}). Resolved by the caller from `SEARCH_TYPO_FALLBACK`;
   * absent ⇒ no fallback. Read only by the wrapper, never by the core.
   */
  typoFallback?: TypoFallbackMode | false;
  /**
   * #2215 — INTERNAL (set only by the {@link searchPeople} wrapper's retry):
   * replace the text-admission clause with the fuzzy clause over
   * `typoFallbackFields("people", mode)`.
   */
  typoFuzzy?: TypoFallbackMode;
  filters?: PeopleFilters;
  /** Phase 3 D-10 — filter results to scholars who have publications in this topic (parent topic slug). */
  topic?: string;
  /**
   * Issue #1513 — single last-name initial for the A–Z directory overflow link.
   * When a single [A-Za-z] letter, hard-scopes the (empty-query) browse result
   * set to surnames beginning with it via a `prefix` on the shared `lastNameSort`
   * keyword. Non-single-letter values are ignored.
   */
  letter?: string;
  /**
   * Issue #309 / SPEC §6.1 — the `SEARCH_PEOPLE_RELEVANCE_MODE` value at
   * request time. The route reads the env and classifies the query; both are
   * passed down so this function stays env-free and re-uses the route's
   * already-computed classification (no second classifier run, no second
   * surname-set fetch). Defaults to `legacy` so headless callers that don't
   * opt in keep today's behavior.
   */
  relevanceMode?: "legacy" | "v3";
  /**
   * Issue #309 / SPEC §6.1.1 — the classifier shape from the route
   * (`classifyPeopleQuery`). `name` routes to the §6.1.2 name template (#309);
   * `topic` / `unclassified` route to the §6.1.3 topic template (#310);
   * `department` routes to the §6.1.4 department template and `hybrid` to the
   * §6.1.4 additive name⊕topic template (#311). `cwid` / `empty` still ride the
   * existing cwid short-circuit / `match_all` browse paths.
   */
  shape?: PeopleQueryClassification;
  /**
   * Issue #310 / SPEC §6.1.3 — the resolved MeSH descriptor's `descendantUis`
   * (descriptor UIs subsumed by the resolved descriptor's tree numbers),
   * computed once by the route via `matchQueryToTaxonomy()`. Drives the
   * topic-shape attribution boost (`terms { publicationMeshUi: descendantUis }`,
   * ×1.5). Empty/absent when the query didn't resolve to a descriptor — the
   * boost function is simply omitted then.
   */
  meshDescendantUis?: string[];
  /**
   * #1977 — the descendant set the match PROVENANCE reads, when it must differ from
   * the one above. Same shape and same invariant: `[self, ...descendants]` of ONE
   * descriptor, `[0]` being the descriptor `meshDescriptorName` names.
   *
   * It exists because the two sets answer different questions. `meshDescendantUis`
   * decides what the attribution boost RANKS, and the matcha spine deliberately
   * widens it to a cluster UNION so the boost spans merged synonyms. The provenance
   * decides what the card CALLS the match, and `computeMatchProvenance` labels
   * everything past `[0]` a "narrower term" of `meshDescriptorName` — a claim the
   * union cannot support, since the cluster representative is its earliest member
   * rather than its broadest, so the union routinely holds the representative's
   * SIBLINGS (see `mergeTermClusters`: it merges on subsumption in either direction,
   * on Jaccard ≥ τ, and transitively).
   *
   * Defaults to `meshDescendantUis`, so a caller with one resolved descriptor — every
   * public search route — is byte-identical and need not pass it.
   */
  meshProvenanceUis?: string[];
  /**
   * #1836 — the query descriptor's ANCESTOR tree-number closure
   * (`meshResolution.ancestorTreeNumbers`), passed only when
   * SEARCH_PEOPLE_CLINICAL_MESH_ANCHOR is on. Drives the cap-free clinical
   * disease-subtree subsumption (`terms { clinicalSpecialtyMeshTree: closure }`)
   * for both the B2 boost and the `clinicalMeshMatch` evidence fallback.
   * Empty/absent ⇒ the clinical clause keeps today's literal-name behavior.
   */
  clinicalMeshTreeClosure?: string[];
  /**
   * #726 — match-type signals for the MeSH concept-admission escalation,
   * derived by the caller from the resolved `MeshResolution`. `meshMatchTier`
   * grades trust (exact > anchored-entry > entry) to weight admission + the
   * attribution boost; `meshAmbiguous` / `meshMatchedFormLength` gate the
   * sparse-escalation floor (don't escalate on an ambiguous or ultra-short
   * resolution). Absent ⇒ no concept-admission escalation (boost-only — today's
   * behaviour).
   */
  meshMatchTier?: MeshMatchTier;
  meshAmbiguous?: boolean;
  meshMatchedFormLength?: number;
  /**
   * PLAN R5 / handoff item 3 — the user-facing match scope. Drives the
   * concept-only result-SET gate: when `concept`, an additional
   * `terms { publicationMeshUi: descendantUis }` predicate is pushed into the
   * always-on `queryFilter` so the People list AND all badge counts shrink to
   * scholars with at least one publication tagged within the resolved
   * descriptor's descendant set (the same set the ×1.5 boost and the per-row
   * reason counts already use). `exact` rides the empty-`descendantUis` path
   * (boost dropped, no set gate); `expanded` (default) is byte-identical to the
   * pre-gate body — it pushes nothing. Absent ⇒ `expanded`.
   */
  scope?: Scope;
  /**
   * Issue #702 / PLAN R4 — build the per-row publication reason counts. The
   * /search route and page always pass `true` (#1440 retired the
   * `SEARCH_PEOPLE_MATCH_EXPLAIN` env lever, on in both envs). When true (and the
   * query is content-shaped), `searchPeople` counts each page scholar's on-topic
   * publications (the `reasonCounts` distinct-pmid agg, or the doc-sourced count
   * under `reasonFromDoc`), which feeds the per-row evidence lines. Pure
   * presentation metadata: no effect on the people query predicate, scoring, or
   * result set. Headless callers default to `false`.
   */
  matchExplain?: boolean;
  /**
   * Issue #967 — when true (and `matchExplain` is on), the `reasonCounts`
   * aggregation also fetches representative publications per page cwid via a
   * `top_hits` sub-agg, surfaced on the evidence line's `pubs`. Pure presentation; no
   * effect on ranking or the result set. Headless callers default to `false`.
   */
  representativePub?: boolean;
  /**
   * D1 (sponsor recency) — when true, project the precomputed `mostRecentPubDate` into `_source`
   * and emit its year as `PeopleHit.mostRecentYear`. Zero extra OpenSearch cost (the field is
   * already stored and used for the recency sort/filter, just not projected). Default false ⇒ the
   * `_source` include-list and hit shape are byte-identical, so no other caller is affected.
   */
  includeMostRecentPub?: boolean;
  /**
   * Sponsor last-name sort — when true, project the ETL's `lastNameSort` into `_source` and emit it
   * as `PeopleHit.lastNameSort`. Zero extra OpenSearch cost (the field is already stored and used
   * for the A–Z sort/prefix filter, just not projected). Default false ⇒ the `_source` include-list
   * and hit shape are byte-identical, so no other caller is affected.
   */
  includeLastName?: boolean;
  /**
   * Issue #688 — the resolved descriptor's display name (the term the user
   * effectively searched), passed alongside `meshDescendantUis` so the
   * provenance string can read "… narrower term of {name}". Absent when the
   * query didn't resolve to a descriptor.
   */
  meshDescriptorName?: string;
  /**
   * Search reason-from-doc — the resolved ROOT concept descriptor UI
   * (`meshResolution.descriptorUi`), used as the O(1) lookup key into each people
   * hit's `_source.meshSubtreeCounts`. Present only when the query resolved to a
   * concept. Distinct from `meshDescendantUis` (the subtree the publications agg
   * filters on): the doc-sourced count is indexed by the root, so the subtree is
   * never iterated at query time.
   */
  meshDescriptorUi?: string;
  /**
   * Two-concept resolution (`SEARCH_MESH_SECONDARY_CONCEPT`) — the second descriptor
   * (`meshResolution.secondaryConcept`), so the tagged evidence line can add the
   * scholar's own count under it ("· 41 under COVID-19"), read O(1) from the same
   * `_source.meshSubtreeCounts` map as the primary. Per-descriptor, NOT co-occurrence:
   * the pair count that drives the concentration boost is not on the people doc.
   * ponytail: thread the pair agg's per-cwid `n` if the eval says "on both" matters.
   * Reason-from-doc path only; absent ⇒ the line is byte-identical.
   */
  meshSecondary?: { descriptorUi: string; name: string };
  /**
   * Search reason-from-doc — `SEARCH_PEOPLE_REASON_FROM_DOC` resolved by the
   * route. When true (and `matchExplain` is on and a concept resolved), the tagged
   * reason count is read from the precomputed people-doc `meshSubtreeCounts`
   * field instead of the publications-index aggregation, which is then SKIPPED
   * entirely — so the broad-concept initial render issues no publications-index
   * query. A mention-only agg still fires when the tagged count is zero and a
   * free-text mention is possible. Default false ⇒ behavior byte-identical to the
   * publications-index agg path.
   */
  reasonFromDoc?: boolean;
  /**
   * Issue #532 — `SEARCH_PEOPLE_DEPT_LEADERSHIP_BOOST` resolved at request
   * time by the route (`resolveDeptLeadershipBoost()`). When true, the
   * department-shape template wraps its body in a multiplicative
   * `function_score` that promotes the queried dept's chair (×3.0) over
   * other dept members. The signal source is `leadership.chairOf` on the
   * scholars-people doc; if the index hasn't been rebuilt with that field
   * (omit-on-empty when not chair / chief), the filter simply never fires
   * and the template's behavior is unchanged. Headless callers default to
   * `false` so the rollout is opt-in.
   */
  deptLeadershipBoost?: boolean;
  /**
   * #1345 — full-time-faculty prominence lever. When `false`, the outer prominence
   * function_score OMITS the flat `+PEOPLE_PROMINENCE_FACULTY_WEIGHT` full_time_faculty
   * term (the expertise-independent employment prior). Resolved route/page-side from
   * `SEARCH_PEOPLE_FACULTY_PROMINENCE` (default ON) so the API and SSR rank identically;
   * headless callers default to today's behavior (`true` — term present).
   */
  facultyProminence?: boolean;
  /**
   * The active-grants prominence lever — companion to `facultyProminence`. When
   * `false`, the outer prominence function_score OMITS the flat
   * `+PEOPLE_PROMINENCE_GRANT_WEIGHT` `hasActiveGrants` term (also an
   * expertise-independent employment prior). Defaults to today's behavior
   * (`true` — term present); a purely topical caller (e.g. sponsor-match's
   * per-term retrieval) passes `false` so ranking reflects only topical fit.
   */
  grantProminence?: boolean;
  /**
   * The PRODUCTIVITY prominence lever — the third employment-adjacent prior, and the
   * one `facultyProminence`/`grantProminence` left unreachable. When `false`, BOTH
   * publication-count terms are omitted:
   *   - the outer additive `ln1p(publicationCount)` `field_value_factor`, and
   *   - the inner multiplicative step functions (`>=20 ⇒ ×1.2`, `5..19 ⇒ ×1.1`).
   *
   * Both, deliberately. Corpus size is priced twice on this path (additively in the
   * outer sum, multiplicatively in the inner product) and levering only one leaves a
   * caller that asked for topical-fit-only still carrying half the prior — which is
   * an uncontrolled measurement, not a partial fix.
   *
   * Why this lever has to exist: dropping the flat faculty and grant terms SHRINKS the
   * outer sum's denominator, so the surviving pubcount term's share of the multiplier
   * RISES. A caller passing `facultyProminence: false, grantProminence: false` — i.e.
   * asking for topical fit only — thereby AMPLIFIES a productivity prior it cannot
   * reach. Matcha's per-term retrieval is exactly that caller.
   *
   * Defaults to today's behavior (`true` — terms present), so `/search` and every
   * existing headless caller emit a byte-identical query body. Note this is an OPTION
   * with a call-site default, never an env flag: every env-resolved knob inside
   * `searchPeople` is process-global and would move BOTH consumers at once, and the
   * public search and Matcha want opposite things here.
   *
   * NOT a reversal of #513's accepted selection bias toward established faculty — that
   * sign-off was for public search, where a prolific generalist outranking a focused
   * specialist is defensible. It does not extend to a caller that has declared topical
   * fit only.
   */
  pubcountProminence?: boolean;
  /**
   * #2068 — the volume-prior ceiling lever, third sibling of `facultyProminence` and
   * `grantProminence` (all three bound a term of the SAME outer prominence
   * `score_mode: sum`). `"capped"` replaces the unbounded `ln1p(publicationCount)`
   * `field_value_factor` with the exact-ceiling step ladder
   * `PEOPLE_PROMINENCE_PUBCOUNT_BANDS`; `"off"` emits today's factor, byte-identically.
   * Applied only on the topic / hybrid / unclassified shapes (the same gate as the area
   * and clinical boosts).
   *
   * Resolved AT THE CALLER, exactly like its two siblings, so a non-/search consumer can
   * pin it rather than inherit the deployment's env: the /search route and the SSR page
   * pass `resolveSearchPeoplePubCountDampen()`, and the Matcha spine
   * (`matcha-spine-run.ts`) pins `"off"`. When ABSENT the resolver is consulted, so
   * headless callers and tests keep today's env-driven behavior.
   */
  pubCountDampen?: PeoplePubCountDampenMode;
  /**
   * Issue #692 — generic-term demotion (mode `on`). When true and `contentQuery`
   * differs from the raw query, the topic + hybrid bodies score on the content
   * query (full query discounted) and highlighting is restricted to the content
   * query. Inert for name/department/cwid/empty shapes. Default false.
   */
  genericDemote?: boolean;
  /** Issue #692 — the query with deprioritized filler tokens removed (computed
   *  once in the route by `stripDeprioritized`). Only consumed when
   *  `genericDemote` is true; ignored otherwise. */
  contentQuery?: string;
  /**
   * Perf — count-only mode for the inactive search tabs. The /search page
   * runs all three corpora on every request, but the two tabs the user
   * isn't viewing need only their total for the "{n} people · {n} pubs ·
   * {n} funding" subhead + tab badges. When true, skip the facet
   * aggregations, scoring, highlighting, and hit emission and return just
   * `total` (with empty hits/facets). `hits.total.value` is computed from
   * the query predicate, so the count is identical to the full search;
   * `post_filter` and scoring don't affect the total, so omitting them is
   * safe. Headless callers default to a full search.
   */
  countOnly?: boolean;
  /**
   * #824 follow-up (match-aware snippet) — resolved-match context the page/route
   * derives from the already-computed `taxonomyMatch` (so there is no added
   * taxonomy resolution inside `searchPeople`). Absent ⇒ no method/topic
   * evidence is derived (headless callers).
   *
   *   - `methodFamily` — the resolved method family's stable
   *     `(supercategory, familyLabel)` identity (from `taxonomyMatch.methodMatches[0]`).
   *     When set, `searchPeople` runs ONE batched `scholar_family` query over the
   *     page cwids (overlay-gated — a suppressed/sensitive family never surfaces)
   *     and emits a `{ kind: "method" }` reason per matching scholar.
   *   - `topics` — the matched research-area topics `{ slug, label }` (from
   *     `taxonomyMatch.areas`). A scholar whose `areasOfInterest` contains a
   *     matched slug gets a `{ kind: "topic" }` reason (lower priority than method).
   *
   * No reindex: both derive at query time. Flag-OFF ⇒ this is never read, no
   * extra query fires, and the per-hit reason/snippet shape is byte-identical to
   * today.
   */
  matchAwareContext?: {
    methodFamily?: { supercategory: string; familyLabel: string } | null;
    topics?: { slug: string; label: string }[];
  };
  /**
   * Scaling fix B — decouple the per-row pub-evidence reason line from the
   * blocking People list render. When true, the publications-index reason
   * aggregation is SKIPPED, so the hits return fast (the People index query
   * only); the publication-count reason / `evidence.pub` is then absent and the
   * per-hit reason falls through to method/topic/concept/areas/bio evidence —
   * the SAME precedence, just without the agg-derived counts. The page paints
   * the list on this fast call and streams the full reason line in a nested
   * Suspense boundary via a second (cache-deduped) call with this OFF. Headless
   * callers default to a full search (`false`).
   */
  skipReasonAgg?: boolean;
  /**
   * Perf — sponsor-match SPINE fan-out breaker. When true, the People-index facet
   * aggregations (deptDivs, personTypes, the two activity + four PI counts, and the
   * attributionMatch telemetry agg) are NOT attached to the search body, so OpenSearch
   * executes none of them. The response's `facets` then read empty (the `?.`
   * aggregation reads below already fall back to []/0) and `attributionBoostFired`
   * reads null (it is opt-in via `includeAttributionTelemetry`, which the spine
   * never sets). Callers that DISCARD facets — the spine's
   * `retrieveCluster` reads only hits/total/pageSize — pay nothing for them: dropping
   * the nine aggs (chief among them the size-200 `deptDivKey` terms agg that loads
   * global ordinals) removes the per-request heap that accumulated across the spine's
   * long sequential per-concept/per-page burst and tripped the OpenSearch parent
   * circuit breaker on broad pastes. Default false ⇒ the /search body is byte-identical
   * (only the `aggs` attachment is gated); the main search keeps every facet.
   */
  skipFacetAggs?: boolean;
  /**
   * #1414(a) — telemetry gate for the `attributionMatch` filter-agg. That agg
   * exists ONLY to compute `attributionBoostFired` for the `search_query`
   * structured log, whose sole reader is `app/api/search/route.ts`. Every other
   * caller (the SSR page's badge + full searches, the sponsor spine) discards
   * it, so by default the agg is NOT attached and `attributionBoostFired` reads
   * null — the same value as "the boost was not in play". Set true only on the
   * search whose result feeds that log, so the eval signal is preserved at zero
   * extra cost on every other people search.
   */
  includeAttributionTelemetry?: boolean;
  /**
   * Research-Area concentration boost (spec: docs/search-research-area-relevance-spec.md).
   * The resolved area's scholars as `{cwid, total}` (relevance×coverage, sorted desc),
   * from `getAreaScholarConcentration`. Applied ONLY on topic/hybrid shapes, as additive
   * tier weights in the prominence `function_score` (reorder-only). Absent/empty ⇒ no
   * boost (today's ranking). Resolved + gated route-side behind `SEARCH_PEOPLE_AREA_BOOST`.
   */
  areaConcentration?: { cwid: string; total: number }[];
  /**
   * MATCHA_GLOSS_RERANK — optional gloss re-ranker (Matcha spine). When `rescoreQuery`
   * is a non-empty string, append an OpenSearch `rescore` that RE-ORDERS the top
   * `window_size` hits by BM25(rescoreQuery) over the active shape's content fields,
   * combined as `1·bm25(tokens) + rescoreWeight·bm25(rescoreQuery)`. NOTE: on a MULTI-SHARD
   * index a `rescore` is NOT recall-neutral — it re-orders each shard's window BEFORE the
   * coordinator merges to the global `size`, so λ changes which docs surface (the 2026-07-22
   * eval measured this churn, confined to the ungraded deep tail). (`rescoreWeight=0` ⇒ base
   * ordering.) Absent/blank ⇒ the /search body is
   * BYTE-IDENTICAL to today (empty spread). Passed only by the spine, per cluster.
   */
  rescoreQuery?: string;
  /** λ = `rescore_query_weight`; the one tunable. Defaults to 1 when a rescore applies. */
  rescoreWeight?: number;
  /**
   * Pool-depth floor for `rescore.window_size` — the caller's FULL retrieval depth
   * (the spine passes `TERM_DEPTH`). `window_size = max(rescoreWindow, from+size)`, so
   * every paged call re-orders the SAME window and the order is consistent across pages
   * (a smaller window would rescore inconsistent sub-windows and drop/dupe rows).
   */
  rescoreWindow?: number;
  /**
   * Concept-depth re-order — see `reorderByConceptDepth`. Applied only on the topic
   * shape, relevance sort, with a resolved `meshDescriptorUi`. Resolved AT THE CALLER
   * (like `pubCountDampen`); absent ⇒ no re-order, no extra `_source` field.
   */
  conceptDepth?: { alpha: number };
  /**
   * Overrides the module-private `PAGE_SIZE` (20) for THIS call's `from`/`size`, the
   * `rescore.window_size` floor, and the result's reported `pageSize`. The Matcha spine passes
   * `TERM_DEPTH` to retrieve a cluster's whole pool in ONE request instead of ≤5 paged calls — a
   * perf simplification with BYTE-IDENTICAL output. It does NOT make the gloss `rescore`
   * recall-neutral (that is false on a multi-shard index — see the `rescoreQuery` docblock).
   * Absent ⇒ `PAGE_SIZE` ⇒ the /search body + result are byte-identical to today.
   */
  pageSize?: number;
};

/**
 * Every decision about a people search that needs no I/O: the query's shape, which flags are
 * live, and which lookups the caller must run first.
 */
export function planPeopleSearch(opts: SearchPeopleCoreOpts) {
  const { q, page = 0 } = opts;
  const effectivePageSize = opts.pageSize ?? PAGE_SIZE;
  const sort = opts.sort ?? "relevance";
  const filters = opts.filters ?? {};
  const trimmed = q.trim();
  // Issue #1513 — A–Z last-name-initial scope. Validated to one letter and
  // lowercased to match the (suffix-stripped, lowercased) `lastNameSort` keyword
  // that `getAZBuckets` and the index share; ignored otherwise.
  const letterPrefix =
    opts.letter && /^[A-Za-z]$/.test(opts.letter) ? opts.letter.toLowerCase() : undefined;

  // Issue #692 — generic-term demotion. Only active when the route asked for it
  // AND there is a real content/full split; otherwise `contentQuery === trimmed`
  // and every demote-gated branch falls back to its original clause.
  const demoteGeneric =
    opts.genericDemote === true && !!opts.contentQuery && opts.contentQuery !== trimmed;
  const contentQuery = demoteGeneric ? (opts.contentQuery as string) : trimmed;

  // Issue #702 — match-explainability: build the per-row publication reason
  // counts (see `opts.matchExplain`).
  const matchExplain = opts.matchExplain === true;
  const representativePub = opts.representativePub === true;
  const includeMostRecentPub = opts.includeMostRecentPub === true;
  const includeLastName = opts.includeLastName === true;
  // Search reason-from-doc — serve the tagged reason count from the people-doc
  // `meshSubtreeCounts` field (O(1) lookup) rather than the publications-index
  // agg. Active only when the flag is on AND the query resolved to a concept
  // (`meshDescriptorUi` is the lookup key). Off ⇒ the existing agg path runs.
  const resolvedConceptUi = opts.meshDescriptorUi ?? "";
  const reasonFromDoc = opts.reasonFromDoc === true && resolvedConceptUi.length > 0;
  // Concept-depth re-order: only where a tagged count can exist and order is by relevance.
  const conceptDepthAlpha =
    opts.shape === "topic" && sort === "relevance" && resolvedConceptUi.length > 0
      ? (opts.conceptDepth?.alpha ?? 0)
      : 0;

  // #824 / #1056 / #1366 — the ResultEvidence model: every hit carries the
  // counted, STACKED `evidenceLines` (method / topic / pub / clinical / areas,
  // derived from query-time data, no reindex). Unconditional since #1440 retired
  // SEARCH_RESULT_EVIDENCE / SEARCH_EVIDENCE_REASON_COUNTS /
  // SEARCH_PEOPLE_MATCH_AWARE_SNIPPET (on in both envs) together with the legacy
  // `matchReason` snippet chain they gated (#967 Phase 3).
  // People-tab "concepts" hint — when on, the evidence TAIL surfaces the
  // scholar's top MeSH descriptors (`topMeshTerms`) instead of the sparse
  // self-reported areas. Flag-OFF ⇒ today's `areas` tail (no-op).
  const conceptHint = resolveSearchPeopleConceptHint();
  const matchAwareContext = opts.matchAwareContext;

  // Issue #259 §1.1 — the people-index query restructure (cross_fields + msm
  // over high-evidence fields, abstracts in a scoring-only should). It was a
  // prod-verified env flag (`SEARCH_PEOPLE_QUERY_RESTRUCTURE`) cutting the
  // 4,303 → low-4-figure scholar-tab result for "electronic health records".
  // SPEC §12 PR-5 (#312) retired the flag: the restructured body is now the
  // unconditional non-template body — the body for the `legacy` rollback mode
  // and the fallback for any shape the §6.1 templates don't route (cwid's
  // secondary interpretation). The old `=off` flat best_fields path is gone.

  // Issue #309 / SPEC §6.1.2 — name-shape template. When the relevance mode is
  // `v3` and the route classified the query as `name`, the body restricts to
  // name fields only (the Problem #2 fix: a surname matching unrelated pubs no
  // longer fans those scholars in via cross_fields). Empty/whitespace queries
  // fall through to the `match_all` browse branch, so gate on a non-empty
  // trimmed query. SPEC §12 PR-5 flipped the default to `v3`; headless callers
  // that don't pass `relevanceMode` get `v3` (a template still requires a
  // matching `shape`, so a shape-less call stays on the restructured body).
  const relevanceMode = opts.relevanceMode ?? "v3";
  const applyNameTemplate = relevanceMode === "v3" && opts.shape === "name" && trimmed.length > 0;

  // Issue #310 / SPEC §6.1.3 — topic-shape template. `topic` (MeSH-resolvable
  // or long queries) and `unclassified` (the soft fallback per §6.1.1) both
  // route here: a re-weighted cross_fields body (pub evidence leads over
  // self-reported AOI, the Problem #1 fix) wrapped in a multiplicative
  // function_score (attribution + productive-author boosts, sparse decay).
  const applyTopicTemplate =
    relevanceMode === "v3" &&
    (opts.shape === "topic" || opts.shape === "unclassified") &&
    trimmed.length > 0;

  // Issue #311 / SPEC §6.1.4 — department-shape template. The classifier returns
  // `department` only for a query that is exactly a known department name (an
  // empty leftover after the dept-prefix strip); a dept name plus extra tokens
  // is routed to `hybrid` instead. So this body never has to fold in "remaining
  // topic tokens" — it is the dept/title/name ladder over the full query, with
  // no pub-derived fields and no function_score wrapper (§6.1.5 decay is
  // topic-shape-only).
  const applyDeptTemplate =
    relevanceMode === "v3" && opts.shape === "department" && trimmed.length > 0;

  // Issue #311 / SPEC §6.1.4 — hybrid template. A surname anchor plus a topic
  // signal (e.g. `cantley ras`), or a department name plus extra tokens. The
  // name-template clauses and the topic boost ladder are combined additively in
  // a single bool (BM25 sums matching should-clauses), so the strong name boost
  // pins the anchored scholar at the top while the topic ladder still ranks the
  // rest by topical evidence. The topic ladder rides as a no-msm cross_fields
  // should-clause (soft/additive, not the topic template's must+msm) so a
  // scholar matching only the topic token still scores. No function_score
  // wrapper: attribution / productive-author / sparse decay are §6.1.3-scoped.
  const applyHybridTemplate =
    relevanceMode === "v3" && opts.shape === "hybrid" && trimmed.length > 0;

  // Descendant-UI set for the attribution boost — empty unless the route
  // resolved the query to a MeSH descriptor.
  const meshDescendantUis = opts.meshDescendantUis ?? [];

  let queryShape: PeopleQueryShape = "restructured_msm";
  if (applyNameTemplate) queryShape = "name_template";
  if (applyTopicTemplate) queryShape = "topic_template";
  if (applyDeptTemplate) queryShape = "department_template";
  if (applyHybridTemplate) queryShape = "hybrid_template";

  // Sparse-profile filter (#152): the indexer flags scholars as
  // `isComplete` only when they have an overview, ≥3 publications, AND an
  // active grant. That collapsed the default browse view to ~190 of ~8.9k
  // active scholars, which read as a directory bug. Apply the filter only
  // when a caller explicitly opts in via `includeIncomplete: false`; the
  // default browse experience now shows the full active scholar set.
  const applySparseFilter = filters.includeIncomplete === false;
  // "Published in last 2 years" cutoff (issue #8 item 15).
  const recentPubCutoff = new Date();
  recentPubCutoff.setFullYear(recentPubCutoff.getFullYear() - 2);

  // #1269 — method-family TIER boost. Independent of the cross_fields recall
  // boost (`methodBoostOn`) and of the snippet flag: reads the already-resolved
  // family from `opts.matchAwareContext` (the route always computes it via
  // `buildMatchAwareContext`, regardless of any flag), so a scholar tagged with
  // the SEARCHED family gets a multiplicative bump over keyword/MeSH-only
  // matches. Null unless the flag is on, the topic template runs, and the query
  // resolved to a single family — then the `match_phrase` factor is omitted and
  // the body is byte-identical to today.
  const methodFamilyTierLabel =
    resolvePeopleMethodFamilyTier() && applyTopicTemplate
      ? opts.matchAwareContext?.methodFamily?.familyLabel?.trim() || null
      : null;
  // POPS clinical evidence (`SEARCH_PEOPLE_CLINICAL_FN`). The clinical signal reaches
  // ranking through the function_score path below, NOT through the boost ladders: the
  // cross_fields text-field variant was measured inert in-VPC and has been removed.
  // The same flag gates the clinical:exact ranking REASON — the `_source` fetch of the
  // reason fields and the `clinicalExactMatch` call — so the label appears exactly where
  // the boost that earned it is live.
  const clinicalReasonOn = resolveSearchPeopleClinicalFn();
  // Count thresholds for the clinical:exact-vs-tagged-pubs reason precedence
  // (env-tunable). Resolved once per request; passed into selectEvidence per hit.
  const clinicalReasonThresholds = clinicalReasonOn
    ? resolveSearchPeopleClinicalReasonThresholds()
    : undefined;
  // #1836 — sub-toggle of the clinical flag: the MeSH disease-subtree subsumption
  // is live only when BOTH clinical and its mesh-anchor flag are on. The query's
  // ancestor tree-number closure drives the `terms` boost + the evidence fallback;
  // empty ⇒ the clinical clause stays byte-identical to today's literal-name path.
  const clinicalMeshOn = clinicalReasonOn && resolveSearchPeopleClinicalMeshAnchor();
  const clinicalMeshClosure = clinicalMeshOn ? (opts.clinicalMeshTreeClosure ?? []) : [];
  // Clinical trials as evidence (SEARCH_PEOPLE_TRIAL_EVIDENCE): trial text joins
  // the topic ladder at a low boost; `conceptUiClause` lets a trial-tagged scholar
  // satisfy the concept attribution boost and the concept-scope gate.
  const trialEvidenceOn = resolveSearchPeopleTrialEvidence();

  // #921 — concept-scope grant axis. When ON (dark by default), collect the
  // cwids of WCM investigators funded on the resolved concept so the People set
  // / facets / count can union them with the publication-tagged scholars below.
  // Flag-off (or non-concept scope / no descriptors) → no Funding round-trip and
  // an empty set, so the query bodies stay byte-identical to today.
  const grantAxisOn =
    opts.scope === "concept" && meshDescendantUis.length > 0 && resolvePeopleConceptGrantAxis();

  // Issue #726 — match-type tier (set by the caller from the resolved
  // descriptor's confidence + curated-anchor count). Drives the graduated
  // attribution weight and the concept-admission boost. Defaults to
  // `exact` so an un-threaded caller keeps the pre-#726 flat ×1.5 attribution.
  const meshTier: MeshMatchTier = opts.meshMatchTier ?? "exact";

  // Issue #726 — escalate-on-sparse concept admission (recall floor, not a
  // maximizer). When the topic query resolved to a TRUSTWORTHY descriptor
  // (unambiguous, matched form >= MESH_MIN_MATCHED_FORM_LEN) and the lexical
  // result is sparse (< MESH_ESCALATION_THRESHOLD), OR-in a
  // `terms { publicationMeshUi }` admission so concept-tagged scholars surface
  // on an otherwise-thin page (e.g. tylenol → acetaminophen authors). The
  // decision is COUNT-GATED so common queries keep count == lexical and aren't
  // diluted; the two-pass cost is paid only on the eligible/sparse path. The
  // floor is ambiguity OR an ultra-short matched form — NOT anchor status — so
  // an unanchored entry-term still escalates (the tylenol 0→N recall win).
  //
  // HOW the count gate is sourced is the B2 lever below: by default (#1414 the
  // reorder) the count comes from the main search's OWN total and we re-run
  // escalated only on sparse (one fewer round-trip on the common non-sparse
  // path); with SEARCH_PEOPLE_CONCEPT_PRECOUNT=on a dedicated cheap size:0
  // pre-count of the lexical predicate decides up front instead. Both source the SAME lexical total against the
  // SAME predicate, so the escalation decision — and therefore `badge == list`
  // — is identical under either state.
  //
  // EXCLUDES `concept` scope: that scope already pushes the SAME
  // `terms { publicationMeshUi }` clause into the always-on `queryFilter`
  // (the #718 result-SET gate), so every surviving doc carries the tag.
  // OR-ing it into the topic `must` would then satisfy minimum_should_match for
  // every doc and make the lexical clause optional — silently widening the
  // precision gate from "lexical ∩ tagged" to "all tagged", the opposite of
  // what concept scope promises. Under `concept` the gate is the admission, so
  // escalation is both redundant and harmful (and any pre-count is wasted).
  const meshConceptEligible =
    applyTopicTemplate &&
    opts.scope !== "concept" &&
    meshDescendantUis.length > 0 &&
    !opts.meshAmbiguous &&
    (opts.meshMatchedFormLength ?? 0) >= MESH_MIN_MATCHED_FORM_LEN;

  // #1951 — `Exact word` actually narrows now. Previously this scope only withheld
  // the resolved descriptor, so the topic must-clause still admitted on
  // `publicationMesh` (concept LABELS, not the scholar's words), on identity fields
  // (name / title / department), and on the `publicationTitles` BLOB — where "gun"
  // in one paper and "violence" in another read as a match for "gun violence". Net
  // effect was a control that changed evidence labels without changing who was
  // returned.
  //
  // Now: admit a scholar iff the query's words literally appear in their own work —
  // in ONE publication, in ONE grant, or in their clinical/self-described profile.
  // The first two are per-document (a real literal match, not a blob coincidence)
  // and cost one capped cwid lookup each; the third rides the people doc with no
  // extra hop. `operator: "and"` throughout: every word must be present.
  //
  // Topic-shape only. On a name or department query the scope control is not a
  // meaningful lever and the shape carries no research evidence, so those bodies
  // stay byte-identical.
  const exactWordNarrowing = applyTopicTemplate && opts.scope === "exact" && trimmed.length > 0;

  // B2 — SEARCH_PEOPLE_CONCEPT_PRECOUNT (#1414 default OFF = the reorder; `=on`
  // opts into the dedicated pre-count path).
  const conceptPrecount = resolvePeopleConceptPrecount();

  return {
    opts,
    page,
    effectivePageSize,
    sort,
    filters,
    trimmed,
    letterPrefix,
    demoteGeneric,
    contentQuery,
    matchExplain,
    representativePub,
    includeMostRecentPub,
    includeLastName,
    resolvedConceptUi,
    reasonFromDoc,
    conceptDepthAlpha,
    conceptHint,
    matchAwareContext,
    applyNameTemplate,
    applyTopicTemplate,
    applyDeptTemplate,
    applyHybridTemplate,
    meshDescendantUis,
    queryShape,
    applySparseFilter,
    recentPubCutoff,
    methodFamilyTierLabel,
    clinicalReasonOn,
    clinicalReasonThresholds,
    clinicalMeshOn,
    clinicalMeshClosure,
    trialEvidenceOn,
    grantAxisOn,
    meshTier,
    meshConceptEligible,
    exactWordNarrowing,
    conceptPrecount,
  };
}

export type PeopleSearchPlan = ReturnType<typeof planPeopleSearch>;

/** Ids the caller resolves before a body can be built. Empty when the plan did not ask. */
export type PeopleSearchLookups = {
  /** Undefined ⇒ not a topic page. */
  topicCwids?: string[];
  /** `plan.grantAxisOn` */
  grantMatchedCwids: string[];
  /** `plan.exactWordNarrowing` */
  exactPubCwids: string[];
  exactGrantCwids: string[];
};

type PeoplePredicate = { must: Record<string, unknown>[]; filter: Record<string, unknown>[] };

// Under SEARCH_PEOPLE_TRIAL_EVIDENCE a trial-tagged scholar also satisfies the concept
// attribution boost and the concept-scope gate.
const conceptUiClause = (uis: string[], trialEvidenceOn: boolean): Record<string, unknown> =>
  trialEvidenceOn
    ? {
        bool: {
          should: [{ terms: { publicationMeshUi: uis } }, { terms: { trialMeshUi: uis } }],
          minimum_should_match: 1,
        },
      }
    : { terms: { publicationMeshUi: uis } };

/** The boosted field lists, plus the phrase-mode `methodTools` clause that replaces a list entry. */
function fieldLadders(plan: PeopleSearchPlan) {
  const { trimmed, trialEvidenceOn } = plan;
  // Issue #824 §4c — method-family boost. When `SEARCH_PEOPLE_METHOD_FAMILY` is
  // on, append the index-time `methodFamily` rollup field to the topic + default
  // boost ladders so a free-text method/tool query ranks scholars who work in
  // that method family. `methodFamily` uses the SAME `scholar_text` analyzer as
  // the other ladder fields, so it joins the `cross_fields` blended group
  // cleanly and does not perturb the `minimum_should_match` token accounting.
  // Default OFF (reindex-then-flip): when off, these are byte-identical spreads
  // of the unchanged constant ladders, so the query is unchanged. The exported
  // constant arrays are NEVER mutated (their msm-parser + snapshot tests stay
  // green) — we only build local copies. Built LAZILY (thunks) so a shape that
  // never reaches the topic/default branch — e.g. a pure name-template query —
  // does not spread a ladder it doesn't use; this preserves the prior
  // per-branch evaluation (a name query never referenced these constants).
  const methodBoostOn = resolvePeopleMethodFamilyBoost();
  // Method TOOLS (every tool name on file, not just a family's exemplars): off unless
  // SEARCH_PEOPLE_METHOD_TOOLS carries a positive weight.
  const methodToolsWeight = resolvePeopleMethodToolsWeight();
  // Phrase mode applies to multi-word queries only. A one-word phrase is just a term match, and
  // as a standalone `should` it outscores the blended ladder entry: on the 12-07 A/B "alzheimer's"
  // lost 2/3 of its MRR to scholars with the disease in a tool name. One word keeps the ladder.
  // ponytail: word count by a split on non-alphanumerics, not the index analyzer; close enough here.
  const methodToolsPhrase =
    resolvePeopleMethodToolsPhrase() &&
    trimmed.split(/[^\p{L}\p{N}']+/u).filter(Boolean).length >= 2;
  const methodToolsFields =
    methodToolsWeight > 0 && !methodToolsPhrase ? [`methodTools^${methodToolsWeight}`] : [];
  // Phrase mode: scoring-only `should` (never admits), like methodContext. A token match let
  // "two-photon" lift "single-photon emission computed tomography" users.
  const methodToolsPhraseShould = (query: string): Record<string, unknown>[] =>
    methodToolsWeight > 0 && methodToolsPhrase && query.trim().length > 0
      ? [{ match_phrase: { methodTools: { query, boost: methodToolsWeight } } }]
      : [];
  const peopleTopicFields = (): string[] => [
    ...PEOPLE_TOPIC_HIGH_EVIDENCE_FIELD_BOOSTS,
    ...(methodBoostOn ? ["methodFamily^4"] : []),
    ...methodToolsFields,
    ...(trialEvidenceOn ? ["trialText^1"] : []),
  ];
  const peopleDefaultFields = (): string[] => [
    ...PEOPLE_HIGH_EVIDENCE_FIELD_BOOSTS,
    ...(methodBoostOn ? ["methodFamily^3"] : []),
    ...methodToolsFields,
  ];
  return { peopleTopicFields, peopleDefaultFields, methodToolsPhraseShould };
}

/** The text clause for the query's shape. */
function buildQueryBranch(plan: PeopleSearchPlan): Record<string, unknown> {
  const {
    opts,
    trimmed,
    demoteGeneric,
    contentQuery,
    applyNameTemplate,
    applyTopicTemplate,
    applyDeptTemplate,
    applyHybridTemplate,
  } = plan;
  // Issue #259 §1.1 — when the restructure flag is on, the multi_match
  // branch is split into a must clause over high-evidence fields (with msm)
  // and a should clause for the publicationAbstracts blob (scoring only).
  // The default `best_fields` multi_match has no token-coverage floor, and
  // `publicationAbstracts` is a concatenated blob of every abstract on the
  // scholar that clears any per-field threshold on its own — so adding msm
  // to the existing flat shape barely tightens anything. The restructure
  // is the fix.
  // Spec correction (v2.2): `type` switched from `best_fields` to
  // `cross_fields`. The §1.1 prose described cross_fields semantics — "a
  // scholar with 'electronic' + 'health' + 'record' scattered across name,
  // areasOfInterest, title, publicationTitles should match" — but the code
  // snippet specified `best_fields`, which picks the single best-matching
  // field and applies msm to its tokens alone. With best_fields, a scholar
  // whose three tokens land in three different fields fails msm (each field
  // sees only 1 of 3). cross_fields blends the field group as one big field
  // for IDF and matching, which is what concept queries actually want.
  //
  // `operator: "or"` is kept (not "and") because OpenSearch ignores msm
  // when operator is "and", and the msm table is exactly what §1.1
  // committed to enforce. For a 3-token query like "electronic health
  // records", and/or are equivalent (msm requires all 3 anyway); they
  // diverge on 4+ tokens where msm allows 25% missing and "and" doesn't.
  const { peopleTopicFields, peopleDefaultFields, methodToolsPhraseShould } = fieldLadders(plan);

  // #1119 — the sibling method-CONTEXT boost (`SEARCH_PEOPLE_METHOD_CONTEXT`). The
  // `methodContext` field is a multi-sentence usage-prose blob, so — UNLIKE the
  // short controlled-vocab `methodFamily` — it must NOT join the cross_fields/msm
  // `must` ladder: a term landing only in usage prose would satisfy
  // minimum-should-match for the whole group and admit an off-topic scholar (the
  // exact reason `publicationAbstracts` is excluded from these ladders; #1056/#1090).
  // It rides a scoring-only `should` match clause instead — nudging rank, never
  // admitting a doc. Independent flag (ships/flips separately from methodFamily);
  // reindex-then-flip + soak. Built lazily so a name-only query never references it.
  const methodContextBoostOn = resolvePeopleMethodContextBoost();
  const methodContextShould = (query: string, boost: number): Record<string, unknown>[] =>
    methodContextBoostOn ? [{ match: { methodContext: { query, boost } } }] : [];

  // #1344 — topic/hybrid proximity boost. Scoring-only `match_phrase` clauses that
  // reward within-a-single-publication co-occurrence of the query terms (slop kept
  // well below the default position_increment_gap of 100 so a phrase can't bridge two
  // unrelated titles in the concatenated `publicationTitles` rollup). Dark by default
  // (flag-OFF ⇒ empty spread ⇒ body byte-identical); never admits (no msm on the bool).
  const topicPhraseBoostOn = resolvePeopleTopicPhraseBoost();
  const phraseBoostShould = (query: string): Record<string, unknown>[] =>
    topicPhraseBoostOn && query.trim().length > 0
      ? [
          { match_phrase: { publicationTitles: { query, slop: 8, boost: 6 } } },
          { match_phrase: { areasOfInterest: { query, slop: 4, boost: 4 } } },
        ]
      : [];

  // Issue #311 / SPEC §6.1.4 — name-template should-clauses, reused by the name
  // template (#309) and as the name half of the hybrid template. The cwid^100
  // term stays in the outer `should` (the existing short-circuit), so it is NOT
  // repeated here.
  const nameTemplateClauses: Record<string, unknown>[] = [
    { match_phrase: { preferredName: { query: trimmed, slop: 2, boost: 30 } } },
    { match: { preferredName: { query: trimmed, boost: 10 } } },
    { match_phrase: { fullName: { query: trimmed, slop: 2, boost: 30 } } },
    { match: { fullName: { query: trimmed, boost: 10 } } },
    { term: { lastNameSort: { value: trimmed.toLowerCase(), boost: 25 } } },
  ];

  // Issue #309 / SPEC §6.1.2 — name-shape template takes precedence over both
  // bodies above when active. Name fields only (preferredName, fullName,
  // lastNameSort): match_phrase (slop 2) rewards exact-order names, plain
  // match catches reversed/initial-only order, and the lastNameSort keyword
  // term is the single-token surname exact hit.
  // #2215 — the typo-fallback retry (wrapper-only; `shape` is cleared there, so
  // no template flag above is set) swaps in the fuzzy name/title clause.
  return opts.typoFuzzy
    ? buildTypoFuzzyClause(trimmed, typoFallbackFields("people", opts.typoFuzzy))
    : applyNameTemplate
      ? {
          bool: {
            should: nameTemplateClauses,
            minimum_should_match: 1,
          },
        }
      : applyDeptTemplate
        ? {
            // Issue #311 / SPEC §6.1.4 — department-shape body. Dept/title/name
            // ladder only: primaryDepartment as a match_phrase (boost 20; a
            // single-token dept name behaves identically to `match`), title at 8,
            // and a soft preferredName/fullName fallback at 2 so an ambiguous
            // surname-like dept query can still surface people. areasOfInterest at
            // 1 is the soft topical fallback. No pub-derived fields, no overview,
            // no function_score (the §6.1.5 sparse decay is topic-shape-only).
            bool: {
              should: [
                { match_phrase: { primaryDepartment: { query: trimmed, boost: 20 } } },
                { match: { primaryTitle: { query: trimmed, boost: 8 } } },
                { match: { preferredName: { query: trimmed, boost: 2 } } },
                { match: { fullName: { query: trimmed, boost: 2 } } },
                { match: { areasOfInterest: { query: trimmed, boost: 1 } } },
              ],
              minimum_should_match: 1,
            },
          }
        : applyHybridTemplate
          ? {
              // Issue #311 / SPEC §6.1.4 — hybrid body. Name-template clauses ⊕ the
              // topic boost ladder, summed by BM25 in one bool. The topic ladder
              // rides as a no-msm cross_fields should-clause (soft/additive — unlike
              // the §6.1.3 topic template's must+msm) so a scholar matching only the
              // topic token still scores; the anchored name's boost (30/25/10) keeps
              // the named scholar at rank 1 (§10 row 4: `cantley ras`).
              bool: {
                should: [
                  ...nameTemplateClauses,
                  // Issue #692 — topic ladder scores on the content query (full query
                  // discounted) when demoting; otherwise the original cross_fields.
                  demoteGeneric
                    ? demoteScoringClause({
                        contentQuery,
                        fullQuery: trimmed,
                        fields: peopleTopicFields(), // #824 §4c — incl. methodFamily^4 when flag on
                        type: "cross_fields",
                      })
                    : {
                        multi_match: {
                          query: trimmed,
                          fields: peopleTopicFields(), // #824 §4c — incl. methodFamily^4 when flag on
                          type: "cross_fields",
                          operator: "or",
                        },
                      },
                  {
                    match: {
                      publicationAbstracts: {
                        query: contentQuery,
                        boost: PEOPLE_TOPIC_ABSTRACTS_BOOST,
                      },
                    },
                  },
                  // #1344 — scoring-only proximity boost (dark by default).
                  ...phraseBoostShould(contentQuery),
                ],
                minimum_should_match: 1,
              },
            }
          : applyTopicTemplate
            ? {
                // Issue #310 / SPEC §6.1.3 — topic-shape body. Same cross_fields + msm
                // shape as the #259 restructure body, but the re-weighted ladder
                // (PEOPLE_TOPIC_HIGH_EVIDENCE_FIELD_BOOSTS) leads with pub-derived
                // evidence over self-reported AOI. publicationAbstracts stays in the
                // scoring-only `should` at the raised topic boost. The three
                // multiplicative modifiers wrap this body via function_score below.
                bool: {
                  must: [
                    // Issue #692 — the topic must-clause gates on the content query
                    // (full query discounted) when demoting; otherwise unchanged.
                    demoteGeneric
                      ? demoteScoringClause({
                          contentQuery,
                          fullQuery: trimmed,
                          fields: peopleTopicFields(), // #824 §4c — incl. methodFamily^4 when flag on
                          type: "cross_fields",
                          msm: PEOPLE_RESTRUCTURED_MSM,
                        })
                      : {
                          multi_match: {
                            query: trimmed,
                            fields: peopleTopicFields(), // #824 §4c — incl. methodFamily^4 when flag on
                            type: "cross_fields",
                            operator: "or",
                            minimum_should_match: PEOPLE_RESTRUCTURED_MSM,
                          },
                        },
                  ],
                  should: [
                    {
                      match: {
                        publicationAbstracts: {
                          query: contentQuery,
                          boost: PEOPLE_TOPIC_ABSTRACTS_BOOST,
                        },
                      },
                    },
                    // #1119 — methodContext is scoring-only here too (topic-raised boost).
                    ...methodContextShould(contentQuery, PEOPLE_TOPIC_METHOD_CONTEXT_BOOST),
                    ...methodToolsPhraseShould(contentQuery),
                    // #1344 — scoring-only proximity boost (dark by default).
                    ...phraseBoostShould(contentQuery),
                  ],
                },
              }
            : {
                // Issue #259 §1.1 / SPEC §12 PR-5 — the restructured body, now the
                // unconditional non-template fallback (legacy rollback mode + any shape
                // the §6.1 templates don't route). cross_fields + msm over the
                // high-evidence fields; publicationAbstracts is a scoring-only should
                // (the blob clears any per-field msm on its own, so it can't admit).
                bool: {
                  must: [
                    {
                      multi_match: {
                        query: trimmed,
                        fields: peopleDefaultFields(), // #824 §4c — incl. methodFamily^3 when flag on
                        type: "cross_fields",
                        operator: "or",
                        minimum_should_match: PEOPLE_RESTRUCTURED_MSM,
                      },
                    },
                  ],
                  should: [
                    {
                      match: {
                        publicationAbstracts: {
                          query: trimmed,
                          boost: PEOPLE_ABSTRACTS_BOOST,
                        },
                      },
                    },
                    // #1119 — methodContext scoring-only should (cannot admit; #1056/#1090).
                    ...methodContextShould(trimmed, PEOPLE_METHOD_CONTEXT_BOOST),
                    ...methodToolsPhraseShould(trimmed),
                  ],
                },
              };
}

/**
 * What decides the result SET: the scoring gate (`must`) and the always-on filters. Every
 * body that reports a total is built on this, so a badge count equals its list.
 */
function buildPredicate(
  plan: PeopleSearchPlan,
  lookups: PeopleSearchLookups,
  escalated: boolean,
): PeoplePredicate {
  const {
    opts,
    trimmed,
    letterPrefix,
    meshDescendantUis,
    applySparseFilter,
    trialEvidenceOn,
    meshTier,
    exactWordNarrowing,
  } = plan;
  const { topicCwids, grantMatchedCwids, exactPubCwids, exactGrantCwids } = lookups;
  const grantAxisActive = grantMatchedCwids.length > 0;
  const queryBranch = buildQueryBranch(plan);

  if (exactWordNarrowing) {
    const topicBool = (queryBranch as { bool: { must: Record<string, unknown>[] } }).bool;
    // ADDED to the lexical clause, never replacing it. `exact` is a narrowing of
    // the default set, so it must stay a SUBSET of it — the literal-match arms are
    // an extra conjunct, not an alternative admission path. Replacing the must
    // instead made `exact` BROADER than the default (measured on staging:
    // `climate` 50 -> 142, `food insecurity` 34 -> 77), because the
    // publications-index lookup returns every author of every matching paper,
    // which is a superset of what the people-doc lexical clause admits.
    topicBool.must = [
      ...topicBool.must,
      {
        bool: {
          should: [
            ...(exactPubCwids.length > 0 ? [{ terms: { cwid: exactPubCwids } }] : []),
            ...(exactGrantCwids.length > 0 ? [{ terms: { cwid: exactGrantCwids } }] : []),
            // The scholar's own words on the people doc. `publicationMesh` is
            // deliberately absent — a MeSH label is the concept, not the wording.
            {
              multi_match: {
                query: trimmed,
                fields: [
                  "overview^2",
                  "areasOfInterest^3",
                  "clinicalSpecialties^2",
                  "clinicalExpertise^2",
                ],
                type: "cross_fields",
                operator: "and",
              },
            },
          ],
          minimum_should_match: 1,
        },
      },
    ];
  }

  // The escalate-on-sparse admission. The lexical total that triggers it is counted by the
  // caller, which then rebuilds the body with `escalated`. applyTopic-
  // Template ⇒ queryBranch IS the topic-shape body (the name / dept / hybrid
  // arms are mutually exclusive shapes), so its `bool.must` is the lexical
  // clause. Wrap it in a should that ALSO admits concept-tagged docs. A
  // concept-only doc (no lexical hit) scores ONLY this terms clause's constant
  // boost (MESH_ADMIT_WEIGHT[tier]); a genuine lexical hit scores BM25 over the
  // high-evidence topic fields (publicationTitles^6, publicationMesh^4, …).
  // #1254 — the admit weights live in a sub-BM25 band (exact 0.1 … partial 0.01,
  // see lib/search.ts) chosen so a concept-only doc cannot outrank a lexical hit
  // even after the #513 prominence multiply; the weights only order the
  // concept-only tail by match-type trust (see docs/search-recall.md; the runtime
  // order check is the gate). Both the count body and the full search
  // body are built on this predicate, so the badge and the list share the admitted
  // set however the gate was sourced.
  // #1952 — escalation relaxes the lexical clause to a `should`, so a scholar with
  // NO lexical match is admitted on the tag alone. `match=concept` never relaxes
  // that clause, so those admits are absent there — and the tagged label must not
  // claim a match the concept scope rejects. Naming both sides lets the reason gate
  // below tell a genuine lexical hit from a mesh-only admit.
  //
  // BOTH are named on purpose. `minimum_should_match: 1` guarantees every admitted
  // hit matched at least one NAMED clause, so an EMPTY `matched_queries` can only
  // mean named-query reporting did not survive the outer `function_score` wrapper —
  // which lets the gate detect that per hit and fail open instead of silently
  // zeroing every tagged label on the sparse path.
  if (escalated) {
    const topicBool = (queryBranch as { bool: { must: Record<string, unknown>[] } }).bool;
    topicBool.must = [
      {
        bool: {
          should: [
            // `must` is the single topic clause (the multi_match / demote wrapper),
            // so `should` + msm:1 here is exactly the previous spread — same
            // matching, same score — it just carries a name now.
            {
              bool: {
                should: topicBool.must,
                minimum_should_match: 1,
                _name: LEXICAL_ADMIT_CLAUSE,
              },
            },
            {
              terms: {
                publicationMeshUi: meshDescendantUis,
                boost: MESH_ADMIT_WEIGHT[meshTier],
                _name: MESH_ADMIT_CLAUSE,
              },
            },
          ],
          minimum_should_match: 1,
        },
      },
    ];
  }

  const must: Record<string, unknown>[] = [];
  if (trimmed.length > 0) {
    const conceptScopeShould: Record<string, unknown>[] = [
      // CWIDs are stored lowercase as a `keyword` field; an exact term
      // match wins over the multi_match by a wide boost so a pasted
      // CWID resolves to its scholar at the top of the result list.
      { term: { cwid: { value: trimmed.toLowerCase(), boost: 100 } } },
      queryBranch,
    ];
    // #921 — admit grant-funded-on-concept scholars into the scoring gate so a
    // scholar funded on the concept but WITHOUT a concept-tagged publication
    // still satisfies `must`. The low constant boost keeps these grant-only
    // matches below publication BM25 evidence (acceptance #3); the always-on
    // filter gate below admits them to the result SET.
    if (grantAxisActive) {
      conceptScopeShould.push({ terms: { cwid: grantMatchedCwids, boost: 0.1 } });
    }
    must.push({
      bool: {
        should: conceptScopeShould,
        minimum_should_match: 1,
      },
    });
  } else {
    must.push({ match_all: {} });
  }

  const sparseClause = applySparseFilter ? { term: { isComplete: true } } : null;
  const topicClause = topicCwids && topicCwids.length > 0 ? { terms: { cwid: topicCwids } } : null;

  // Filter classification:
  //   - "Always-on" filters (sparse-profile, topic pre-filter) belong on
  //     the main query so aggregations respect them — bucket counts for
  //     hidden profiles or out-of-topic scholars would be misleading.
  //   - "User-axis" filters (deptDiv, personType, activity) move to
  //     post_filter so the aggregations see the unfiltered hit set and
  //     each per-axis agg can re-apply only the OTHER user-axis filters
  //     to compute correct excluding-self counts. Without this split, a
  //     filter aggregation operating inside a query that already has
  //     personType=X applied would only ever see personType=X docs and
  //     collapse the personType facet to one bucket.
  const queryFilter: Record<string, unknown>[] = [];
  if (sparseClause) queryFilter.push(sparseClause);
  if (topicClause) queryFilter.push(topicClause);
  // #1513 — always-on so the list AND facet/badge counts all scope to the letter.
  if (letterPrefix) queryFilter.push({ prefix: { lastNameSort: letterPrefix } });

  // PLAN R5 / handoff item 3 — concept-only result-SET gate. Under `concept`
  // scope (and only when the query resolved to a descriptor, so
  // `meshDescendantUis` is non-empty), admit only scholars with at least one
  // publication tagged within the descendant set — the same set already used by
  // the ×1.5 attribution boost and the per-row reason counts. Pushed into the
  // always-on filter so the People list, the facet aggregations, AND the
  // countOnly badge all shrink together. `expanded` pushes nothing here, so its
  // query body stays byte-identical to today; `exact` rides the empty-set path
  // (`meshDescendantUis = []` ⇒ the guard is skipped, boost-drop only).
  if (opts.scope === "concept" && meshDescendantUis.length > 0) {
    // #921 — when the grant axis is active, the set gate admits scholars tagged
    // with the concept in a publication OR funded on it (a should over the two
    // cwid/mesh predicates); de-dup is automatic. Flag-off keeps the original
    // single `terms` gate, so the body is byte-identical to today.
    queryFilter.push(
      grantAxisActive
        ? {
            bool: {
              should: [
                conceptUiClause(meshDescendantUis, trialEvidenceOn),
                { terms: { cwid: grantMatchedCwids } },
              ],
              minimum_should_match: 1,
            },
          }
        : conceptUiClause(meshDescendantUis, trialEvidenceOn),
    );
  }

  return { must, filter: queryFilter };
}

/** The user's facet selections as clauses, whole (`post_filter`) and minus one axis (that axis's counts). */
function buildUserAxes(plan: PeopleSearchPlan) {
  const { filters, recentPubCutoff } = plan;
  // Build named filter clauses so we can rebuild per-facet aggregations that
  // EXCLUDE the facet's own selection (mockup behaviour: ticking
  // "Full-time faculty" should not collapse the Person-type list to just
  // that one bucket — the other type rows still need accurate counts).
  const deptDivClause =
    filters.deptDiv && filters.deptDiv.length > 0
      ? { terms: { deptDivKey: filters.deptDiv } }
      : null;
  const personTypeClause =
    filters.personType && filters.personType.length > 0
      ? { terms: { personType: filters.personType } }
      : null;
  const activityClauses: Record<string, unknown>[] = [];
  if (filters.activity && filters.activity.length > 0) {
    const should: Record<string, unknown>[] = [];
    if (filters.activity.includes("has_grants")) {
      should.push({ term: { hasActiveGrants: true } });
    }
    if (filters.activity.includes("recent_pub")) {
      should.push({ range: { mostRecentPubDate: { gte: recentPubCutoff.toISOString() } } });
    }
    activityClauses.push({ bool: { should, minimum_should_match: 1 } });
  }
  // #2300 — `isClinical` / `professorialRank` clauses, gated behind
  // `SEARCH_PEOPLE_CLINICAL_RANK_FACETS`. Off (or the caller didn't pass the
  // filter) ⇒ `null`, so the query body + facet aggs are byte-identical to
  // today — the params are accepted (route.ts always parses them) but the
  // clause never materializes pre-flip/pre-reindex.
  const clinicalRankFacetsOn = resolveSearchPeopleClinicalRankFacets();
  // Closer in shape to `activityClauses`' single-boolean `term` clause than
  // to `personTypeClause`'s multi-select `terms` — a plain `term` match.
  const isClinicalClause =
    clinicalRankFacetsOn && filters.isClinical === true ? { term: { isClinical: true } } : null;
  // Multi-select keyword, same `terms` shape as `personTypeClause`.
  const professorialRankClause =
    clinicalRankFacetsOn && filters.professorialRank && filters.professorialRank.length > 0
      ? { terms: { professorialRank: filters.professorialRank } }
      : null;
  // #2306 — "Early Stage Investigator" clause, gated behind its OWN flag
  // (`SEARCH_PEOPLE_ESI_FACET`) — an independent kill switch from the
  // clinical/rank pair above, since `esiEligible` is a novel derivation, not
  // a direct column copy. Same single-boolean `term` shape as `isClinical`.
  const earlyStageInvestigatorClause =
    resolveSearchPeopleEsiFacet() && filters.earlyStageInvestigator === true
      ? { term: { esiEligible: true } }
      : null;
  // Institution clause, gated behind `SEARCH_PEOPLE_INSTITUTION_FACET`. Same
  // multi-select `terms` shape and accept-but-no-op-while-off posture as
  // `professorialRankClause`.
  const institutionFacetOn = resolveSearchPeopleInstitutionFacet();
  const institutionClause =
    institutionFacetOn && filters.institution && filters.institution.length > 0
      ? { terms: { primaryOrgCode: filters.institution } }
      : null;
  const researchTypeFacetOn = resolveSearchPeopleResearchTypeFacet();
  const researchTypeNestedOn = resolveSearchPeopleResearchTypeNested();
  const researchTypeClause = researchTypeFacetOn
    ? researchTypeFilterClause(filters.researchType, researchTypeNestedOn)
    : null;

  // Issue #233 — PI facet clause. Single-select; `pi=multi` carries an
  // additional `piMin` threshold clamped to [PI_MIN_FLOOR, PI_MIN_CEILING].
  // Out-of-range `piMin` values are clamped silently so saved bookmarks with
  // stale values still return the highest-defined bucket rather than empty.
  const piMode: PiFilter | undefined = filters.pi;
  const piMin = Math.min(PI_MIN_CEILING, Math.max(PI_MIN_FLOOR, filters.piMin ?? PI_MIN_FLOOR));
  const piClauseFor = (mode: PiFilter, threshold: number): Record<string, unknown> => {
    if (mode === "any") return { term: { piRoleEver: true } };
    if (mode === "active") return { range: { activePiGrantCount: { gte: 1 } } };
    return { range: { activePiGrantCount: { gte: threshold } } };
  };
  const piClause = piMode ? piClauseFor(piMode, piMin) : null;

  const userAxisFilters: Record<string, unknown>[] = [];
  if (deptDivClause) userAxisFilters.push(deptDivClause);
  if (personTypeClause) userAxisFilters.push(personTypeClause);
  for (const c of activityClauses) userAxisFilters.push(c);
  if (piClause) userAxisFilters.push(piClause);
  if (isClinicalClause) userAxisFilters.push(isClinicalClause);
  if (professorialRankClause) userAxisFilters.push(professorialRankClause);
  if (earlyStageInvestigatorClause) userAxisFilters.push(earlyStageInvestigatorClause);
  if (institutionClause) userAxisFilters.push(institutionClause);
  if (researchTypeClause) userAxisFilters.push(researchTypeClause);

  // Helper: user-axis filters with one axis omitted, for that axis's
  // excluding-self aggregation. Always-on filters are inherited from the
  // main query context, so they don't appear here.
  const filtersExcept = (
    axis:
      | "deptDiv"
      | "personType"
      | "activity"
      | "pi"
      | "isClinical"
      | "professorialRank"
      | "earlyStageInvestigator"
      | "institution"
      | "researchType",
  ) => {
    const out: Record<string, unknown>[] = [];
    if (axis !== "deptDiv" && deptDivClause) out.push(deptDivClause);
    if (axis !== "personType" && personTypeClause) out.push(personTypeClause);
    if (axis !== "activity") for (const c of activityClauses) out.push(c);
    if (axis !== "pi" && piClause) out.push(piClause);
    if (axis !== "isClinical" && isClinicalClause) out.push(isClinicalClause);
    if (axis !== "professorialRank" && professorialRankClause) out.push(professorialRankClause);
    if (axis !== "earlyStageInvestigator" && earlyStageInvestigatorClause)
      out.push(earlyStageInvestigatorClause);
    if (axis !== "institution" && institutionClause) out.push(institutionClause);
    if (axis !== "researchType" && researchTypeClause) out.push(researchTypeClause);
    return out;
  };

  return {
    userAxisFilters,
    filtersExcept,
    piMin,
    piClauseFor,
    clinicalRankFacetsOn,
    institutionFacetOn,
    researchTypeFacetOn,
    researchTypeNestedOn,
  };
}

/** Facet counts. */
function buildFacetAggs(
  plan: PeopleSearchPlan,
  axes: ReturnType<typeof buildUserAxes>,
  queryFilter: Record<string, unknown>[],
): Record<string, unknown> {
  const { opts, applyTopicTemplate, meshDescendantUis, recentPubCutoff } = plan;
  const {
    filtersExcept,
    piMin,
    piClauseFor,
    clinicalRankFacetsOn,
    institutionFacetOn,
    researchTypeFacetOn,
    researchTypeNestedOn,
  } = axes;
  // Per-facet "filter aggregation" pattern: each agg re-applies all filters
  // EXCEPT its own axis, so the bucket counts you see on the unticked rows
  // reflect what would happen if you ticked them in addition to the current
  // selection. Ticking another row in the same group OR's within that
  // group; ticking a row in another group AND's. Implementation lives
  // entirely in the request body — no separate round-trip per facet.
  // #1411 — every agg below is a top-level filter-context aggregation, so it already
  // operates on the main-query matched set (`{ bool: { must, filter: queryFilter } }`,
  // before post_filter). Re-embedding the lexical `must` inside each agg's own bool is
  // therefore redundant: it re-evaluates the ~9-clause `multi_match` once per agg without
  // changing a single bucket count. Dropped here — the aggs now carry ONLY their
  // excluding-self `filter` reconstruction and inherit `must` from query scope. Counts
  // are bucket-for-bucket identical; the request just stops re-matching the query text
  // N times. (No `_score`-consuming aggs exist here, so filter-context is exact.)
  return {
    deptDivs: {
      filter: { bool: { filter: filtersExcept("deptDiv") } },
      // 200 covers the long tail comfortably — ~30 departments × handful
      // of divisions + ~20 centers + free-text fallbacks. Labels are
      // resolved server-side in the page (see PeopleResults) so the
      // bucket key is the only thing OpenSearch needs to return.
      aggs: { keys: { terms: { field: "deptDivKey", size: 200 } } },
    },
    personTypes: {
      filter: { bool: { filter: filtersExcept("personType") } },
      aggs: { keys: { terms: { field: "personType", size: 10 } } },
    },
    activityHasGrants: {
      filter: {
        bool: {
          filter: [...filtersExcept("activity"), { term: { hasActiveGrants: true } }],
        },
      },
    },
    activityRecentPub: {
      filter: {
        bool: {
          filter: [
            ...filtersExcept("activity"),
            { range: { mostRecentPubDate: { gte: recentPubCutoff.toISOString() } } },
          ],
        },
      },
    },
    // Issue #233 — PI facet bucket counts. Each agg re-applies the
    // user-axis filters EXCEPT `pi`, then layers the option's own predicate
    // on top — so the count beside an unticked radio reflects what the
    // result set would be if the user picked that option (filters-except
    // pattern, matching `activityHasGrants`). `piNone` carries the
    // total-without-pi-filter so the "No filter" radio shows a baseline
    // count next to it. `piMulti` uses the current `piMin`.
    piNone: {
      filter: { bool: { filter: filtersExcept("pi") } },
    },
    piAny: {
      filter: {
        bool: {
          filter: [...filtersExcept("pi"), piClauseFor("any", piMin)],
        },
      },
    },
    piActive: {
      filter: {
        bool: {
          filter: [...filtersExcept("pi"), piClauseFor("active", piMin)],
        },
      },
    },
    piMulti: {
      filter: {
        bool: {
          filter: [...filtersExcept("pi"), piClauseFor("multi", piMin)],
        },
      },
    },
    // #2300 — `isClinical` / `professorialRank` facet aggs, attached ONLY
    // when `SEARCH_PEOPLE_CLINICAL_RANK_FACETS` is on — while off, neither
    // key exists on `aggs` so the request body (and the facets response,
    // which falls back to `0` / `[]` for an absent key below) is
    // byte-identical to today.
    ...(clinicalRankFacetsOn
      ? {
          // Excluding-self true/false counts, matching `activityHasGrants`'s
          // filter+term-clause template (the closer shape per spec) — one agg
          // per boolean state rather than a `terms` agg on the field, so both
          // counts share the exact-same filtersExcept reconstruction.
          isClinicalTrue: {
            filter: {
              bool: { filter: [...filtersExcept("isClinical"), { term: { isClinical: true } }] },
            },
          },
          isClinicalFalse: {
            filter: {
              bool: { filter: [...filtersExcept("isClinical"), { term: { isClinical: false } }] },
            },
          },
          // Multi-select keyword buckets, same `terms` shape as `personTypes`.
          // size 10 gives headroom past the 3 known values (Assistant /
          // Associate / Professor) without needing per-release tuning.
          professorialRanks: {
            filter: { bool: { filter: filtersExcept("professorialRank") } },
            aggs: { keys: { terms: { field: "professorialRank", size: 10 } } },
          },
        }
      : {}),
    // #2306 — "Early Stage Investigator" facet agg, attached ONLY when
    // `SEARCH_PEOPLE_ESI_FACET` is on — independent flag from the pair above.
    ...(resolveSearchPeopleEsiFacet()
      ? {
          earlyStageInvestigatorTrue: {
            filter: {
              bool: {
                filter: [
                  ...filtersExcept("earlyStageInvestigator"),
                  { term: { esiEligible: true } },
                ],
              },
            },
          },
          earlyStageInvestigatorFalse: {
            filter: {
              bool: {
                filter: [
                  ...filtersExcept("earlyStageInvestigator"),
                  { term: { esiEligible: false } },
                ],
              },
            },
          },
        }
      : {}),
    // Institution facet agg, attached ONLY when `SEARCH_PEOPLE_INSTITUTION_FACET`
    // is on — same absent-key-while-off posture as `professorialRanks` above.
    ...(institutionFacetOn
      ? {
          // Multi-select keyword buckets, same `terms` shape as `personTypes`.
          // size 50 gives headroom past the ~30 codes in `lib/institutions.ts`.
          institutions: {
            filter: { bool: { filter: filtersExcept("institution") } },
            aggs: { keys: { terms: { field: "primaryOrgCode", size: 50 } } },
          },
        }
      : {}),
    ...(researchTypeFacetOn
      ? {
          researchTypes: {
            filter: { bool: { filter: filtersExcept("researchType") } },
            aggs: {
              keys: {
                terms: { field: "researchType", size: 10 },
                // Nested children: physician / non-physician within each kind.
                ...(researchTypeNestedOn
                  ? {
                      aggs: {
                        physician: { filter: { term: { isPhysician: true } } },
                        other: { filter: { term: { isPhysician: false } } },
                      },
                    }
                  : {}),
              },
            },
          },
        }
      : {}),
    // Issue #310 / SPEC §9 — `attributionBoostFired` telemetry. Counts docs in
    // the scored set (must + always-on filters, i.e. the function_score scope,
    // before post_filter) that ALSO carry a descendant UI. `doc_count > 0`
    // means the attribution boost (#726-graduated) moved at least one result.
    // #1414(a) — telemetry-only agg; attached only when the caller will log it
    // (`includeAttributionTelemetry`), and only when the topic template is
    // active AND the query resolved.
    ...(opts.includeAttributionTelemetry && applyTopicTemplate && meshDescendantUis.length > 0
      ? {
          attributionMatch: {
            filter: {
              bool: {
                // #1411 — `must` (and the re-listed `queryFilter`) are inherited from the
                // main-query scope this filter-agg runs in; only the descendant-UI
                // predicate narrows the count. `queryFilter` is left in place (cheap,
                // redundant) to keep this a pure `must`-removal.
                filter: [...queryFilter, { terms: { publicationMeshUi: meshDescendantUis } }],
              },
            },
          },
        }
      : {}),
  };
}

/** Topic shape's inner, multiplicative layer. Empty for every other shape. */
function buildTopicScoreFunctions(plan: PeopleSearchPlan): Record<string, unknown>[] {
  const {
    opts,
    applyTopicTemplate,
    meshDescendantUis,
    applySparseFilter,
    methodFamilyTierLabel,
    trialEvidenceOn,
    meshTier,
  } = plan;
  // Issue #310 / SPEC §6.1.3 — the three multiplicative function_score
  // modifiers that wrap the topic-shape body. All `boost_mode: multiply`,
  // composed via `score_mode: multiply`; a function whose filter doesn't match
  // a doc contributes a factor of 1, so they compose cleanly.
  //
  //   1. Attribution: MESH_ATTRIBUTION_WEIGHT[tier] (#726: exact 1.5 /
  //      anchored-entry 1.3 / entry 1.15) for scholars whose publicationMeshUi
  //      intersects the resolved descriptor's descendantUis (the §0.3 Phase-2A
  //      mechanism). Omitted when the query didn't resolve to a descriptor.
  //   2. Productive-author: ×1.2 for >= 20 pubs, ×1.1 for [5, 20). Mutually
  //      exclusive ranges so a prolific author gets 1.2, not 1.1×1.2.
  //   3. Sparse decay (§6.1.5): ×0.7 for scholars lacking ALL of a non-trivial
  //      overview (> 200 chars), >= 3 AOI terms, and any publications. Gated
  //      off when the #152 hard cull is on (test row 7 — no double-up).
  const applySparseDecay = applyTopicTemplate && !applySparseFilter;
  const scoreFunctions: Record<string, unknown>[] = [];
  if (applyTopicTemplate) {
    if (meshDescendantUis.length > 0) {
      scoreFunctions.push({
        filter: conceptUiClause(meshDescendantUis, trialEvidenceOn),
        // Issue #726 — graduate the former flat ×1.5 by match-type trust
        // (exact 1.5 / anchored-entry 1.3 / entry 1.15). Always-on when a
        // descriptor resolved, independent of the escalation gate above.
        weight: MESH_ATTRIBUTION_WEIGHT[meshTier],
      });
      // Clinical research: a PI trial tagged in the concept earns its own multiplier on top
      // (SEARCH_PEOPLE_TRIAL_MESH_WEIGHT; 1 ⇒ nothing pushed, body unchanged).
      const trialMeshWeight = trialEvidenceOn ? resolveSearchPeopleTrialMeshWeight() : 1;
      if (trialMeshWeight > 1) {
        scoreFunctions.push({
          filter: { terms: { trialMeshUi: meshDescendantUis } },
          weight: trialMeshWeight,
        });
      }
    }
    // #1269 — explicit method-tag tier. A scholar whose `methodFamily` rollup
    // contains the resolved family label (`match_phrase`, same `scholar_text`
    // analyzer) is boosted above keyword/MeSH-only matches. Composes
    // multiplicatively with the attribution boost above, so tagged+MeSH >
    // tagged-only > MeSH-only > neither. Off ⇒ `methodFamilyTierLabel` is null
    // and nothing is pushed.
    // Contract: docs/search-relevance-contract.md § Layer 2, rule O1 — OPEN VIOLATION.
    // `methodFamilyTierLabel` comes from a lexical token-boundary match of the query against
    // the family's own label, never from the resolved descriptor, so two queries that resolve
    // to the SAME concept can differ by this x2.0 on spelling alone (`gene therapy` carries
    // it, `gene therapies` does not, on identical result sets). Regression pair for any
    // change here: probe both forms and require convergence.
    if (methodFamilyTierLabel) {
      scoreFunctions.push({
        filter: { match_phrase: { methodFamily: methodFamilyTierLabel } },
        weight: PEOPLE_METHOD_FAMILY_TAG_WEIGHT,
      });
    }
    // The inner, MULTIPLICATIVE half of the productivity prior. Gated by the same
    // `pubcountProminence` lever as the outer additive `ln1p` term: corpus size is
    // priced twice on this path, and a caller that asked for topical fit only must
    // shed both or it is carrying half the prior it opted out of.
    if (opts.pubcountProminence !== false) {
      scoreFunctions.push({
        filter: { range: { publicationCount: { gte: 20 } } },
        weight: 1.2,
      });
      scoreFunctions.push({
        filter: { range: { publicationCount: { gte: 5, lt: 20 } } },
        weight: 1.1,
      });
    }
    if (applySparseDecay) {
      scoreFunctions.push({
        filter: {
          bool: {
            must: [
              { range: { overviewLength: { lte: 200 } } },
              { range: { aoiTermCount: { lt: 3 } } },
              { term: { publicationCount: 0 } },
            ],
          },
        },
        weight: 0.7,
      });
    }
  }
  return scoreFunctions;
}

/** The outer, additive layer shared by every v3 shape. Empty ⇒ no wrapper. */
function buildProminenceFunctions(plan: PeopleSearchPlan): Record<string, unknown>[] {
  const {
    opts,
    trimmed,
    applyNameTemplate,
    applyTopicTemplate,
    applyDeptTemplate,
    applyHybridTemplate,
    clinicalReasonOn,
    clinicalMeshClosure,
  } = plan;
  // Issue #513 / baseline §5.4 — prominence factor across all v3 shapes. The
  // composition is additive (`score_mode: sum`) so the final score is
  //   inner_score × (BASE + ln1p(FACTOR·publicationCount) + FACULTY[·faculty] + GRANT[·grant])
  // where `inner_score` is the raw text score for name / dept / hybrid, OR the
  // topic template's multiplicative inner_score for the topic shape. For topic,
  // the prominence factor is the OUTER function_score wrapping the existing
  // multiplicative attribution + productive-author + sparse-decay layer
  // (#513-followup: the deferred §5.4 calibration step). Additive-over-
  // multiplicative is load-bearing — a blunt multiplicative pub-count factor
  // composed with attribution × productivity blew up established authors
  // disproportionately ("melanoma distortion") in the §5.4 probe; nesting keeps
  // the topic-relevance shape intact and applies prominence once.
  //
  // BASE floors the multiplier at 1 so a no-pub non-faculty scholar keeps its
  // inner score rather than being zeroed by ln1p(0)=0; faculty / active-grant
  // are additive boosts that can't override a large pub-count gap.
  const applyProminence =
    applyNameTemplate || applyDeptTemplate || applyHybridTemplate || applyTopicTemplate;
  // Research-Area concentration boost (spec §3.2). Topic/hybrid shapes only — never
  // name/dept (a name query that incidentally matched an area must not be reordered by
  // it). Additive tier weights in the outer prominence function_score; reorder-only.
  const areaBoostFunctions: Record<string, unknown>[] =
    (applyTopicTemplate || applyHybridTemplate) &&
    opts.areaConcentration &&
    opts.areaConcentration.length > 0
      ? buildAreaBoostFunctions(opts.areaConcentration)
      : [];
  // Track B / B2 — clinical-specialty function_score boost (spec: docs/search-trackA-clinical-
  // inert-finding.md). Topic/hybrid only, like the area boost. An additive weight on docs whose
  // board-derived `clinicalSpecialties` match the query — bypasses the cross_fields blend that
  // made the removed text-field variant inert. `match` (analyzed) handles case
  // ("obesity" → "Obesity"); `clinicalSpecialties` ONLY (board-derived, high precision) — NOT the
  // noisy `clinicalExpertise` free-text. No-ops when no specialty matches (e.g. "hypertension").
  // #1836 — when the mesh-anchor flag is on and the query resolved to a
  // descriptor, OR the literal specialty match with a cap-free tree-number
  // subsumption clause (`clinicalSpecialtyMeshTree` ∩ the query's ancestor
  // closure). One bool-should filter so the weight fires ONCE if either arm
  // matches (no double count). Closure empty ⇒ falls back to today's `match`.
  const clinicalFilter: Record<string, unknown> =
    clinicalMeshClosure.length > 0
      ? {
          bool: {
            should: [
              { match: { clinicalSpecialties: trimmed } },
              { terms: { clinicalSpecialtyMeshTree: clinicalMeshClosure } },
            ],
            minimum_should_match: 1,
          },
        }
      : { match: { clinicalSpecialties: trimmed } };
  const clinicalFnFunctions: Record<string, unknown>[] =
    (applyTopicTemplate || applyHybridTemplate) && clinicalReasonOn && trimmed.length > 0
      ? [
          {
            filter: clinicalFilter,
            weight: resolveSearchPeopleClinicalFnWeight(),
          },
        ]
      : [];
  // Contract: docs/search-relevance-contract.md § Layer 2. These are the query-INDEPENDENT
  // priors, and rule O3 requires each to state a ceiling. The ln1p(publicationCount) factor
  // has none — unfiltered and unbounded — and is logged as an O3 violation in that
  // document's register. #2068 bounds it with the SEARCH_PEOPLE_PUBCOUNT_DAMPEN=capped
  // step ladder below. Do NOT instead bound it with `max_boost` on the wrapper: that caps
  // the SUM and truncates every other term with it (rule O4).
  //
  // #2068 — the volume prior, in one of two mutually exclusive shapes:
  //   "off"    (default) → today's single unbounded ln1p field_value_factor, emitted
  //                        byte-identically (a one-element spread lands the SAME object
  //                        in the SAME slot);
  //   "capped"           → PEOPLE_PROMINENCE_PUBCOUNT_BANDS, one disjoint filter+weight
  //                        clause per band, ceiling PEOPLE_PROMINENCE_PUBCOUNT_CEILING.
  // THREE shapes, not two — the same gate as areaBoostFunctions / clinicalFnFunctions
  // above: `applyTopicTemplate` is itself `shape === "topic" || shape === "unclassified"`
  // (the classifier's catch-all fallback), so with `applyHybridTemplate` the ladder covers
  // topic + unclassified + hybrid. `applyProminence` is the OR of all four v3 templates,
  // and volume is a reasonable tiebreak for a name lookup even though it is a lie for a
  // topical query, so an ungated ladder would also move `name` and `department` ranking.
  // P = 0 matches no band, which reproduces the `missing: 0` / ln1p(0) = 0 contribution of
  // the factor it replaces.
  // ORDERING ONLY: these are function_score functions over already-matched docs —
  // publicationCount enters no queryFilter / must / post_filter, so `total` and every
  // facet bucket count are identical in both modes.
  //
  // `opts.pubCountDampen` is resolved AT THE CALLER (like `facultyProminence` /
  // `grantProminence`) so a non-/search consumer can pin the lever instead of inheriting
  // the deployment's env — the Matcha spine pins "off". Absent ⇒ consult the resolver.
  const pubCountDampenMode = opts.pubCountDampen ?? resolveSearchPeoplePubCountDampen();
  const applyPubCountLadder =
    (applyTopicTemplate || applyHybridTemplate) && pubCountDampenMode === "capped";
  // (Gated on `applyProminence` as well so nothing is built — or dereferenced — for a
  // shape that emits no prominence wrapper at all, e.g. legacy mode.)
  const pubCountFunctions: Record<string, unknown>[] = !applyProminence
    ? []
    : applyPubCountLadder
      ? PEOPLE_PROMINENCE_PUBCOUNT_BANDS.map((band) => ({
          filter: {
            range: {
              publicationCount:
                band.lt === undefined ? { gte: band.gte } : { gte: band.gte, lt: band.lt },
            },
          },
          weight: band.weight,
        }))
      : [
          {
            field_value_factor: {
              field: "publicationCount",
              modifier: "ln1p",
              factor: PEOPLE_PROMINENCE_PUBCOUNT_FACTOR,
              missing: 0,
            },
          },
        ];
  return applyProminence
    ? [
        { weight: PEOPLE_PROMINENCE_BASE_WEIGHT },
        // The productivity prior (plain ln1p or the #2068 capped ladder, per
        // `pubCountFunctions` above), dropped entirely when `pubcountProminence` is off.
        // Paired with the inner step functions below — see `pubcountProminence`, which
        // gates both halves of the same double-priced signal.
        ...(opts.pubcountProminence !== false ? pubCountFunctions : []),
        // #1345 — the flat full_time_faculty prominence term, dropped when the
        // faculty-prominence lever is off (expertise-independent employment prior).
        ...(opts.facultyProminence !== false
          ? [
              {
                // Part-time faculty count as full-time.
                filter: {
                  terms: {
                    personType: [PEOPLE_FULL_TIME_FACULTY_PERSON_TYPE, "part_time_faculty"],
                  },
                },
                weight: PEOPLE_PROMINENCE_FACULTY_WEIGHT,
              },
            ]
          : []),
        // The flat active-grants prominence term, dropped when the grant-prominence
        // lever is off (expertise-independent employment prior), mirroring faculty above.
        ...(opts.grantProminence !== false
          ? [
              {
                filter: { term: { hasActiveGrants: true } },
                weight: PEOPLE_PROMINENCE_GRANT_WEIGHT,
              },
            ]
          : []),
        ...areaBoostFunctions,
        ...clinicalFnFunctions,
      ]
    : [];
}

/** The predicate wrapped in its scoring layers. Reorders; never changes the result set. */
function buildScoringQuery(
  plan: PeopleSearchPlan,
  predicate: PeoplePredicate,
): Record<string, unknown> {
  const { opts, trimmed, applyTopicTemplate, applyDeptTemplate } = plan;
  // Issue #532 — dept-shape leadership boost. Mutually exclusive with the
  // topic-shape body above (different `shape` values), so the inner
  // function_score slot is shared. `score_mode: max` so a scholar who
  // happens to be both a chair AND a chief (rare, but legal at WCM) takes
  // the stronger of the two factors rather than the product. The chief
  // filter is included for forward compatibility — today's classifier never
  // routes division-name queries to dept-shape, so the chief filter is
  // dormant on dept queries; it will fire once a future division-shape
  // (or division-name expansion to `knownDepartments`) lands.
  const applyDeptLeadershipBoost =
    applyDeptTemplate && (opts.deptLeadershipBoost ?? false) && trimmed.length > 0;
  const deptLeadershipFunctions: Record<string, unknown>[] = applyDeptLeadershipBoost
    ? [
        {
          filter: { term: { "leadership.chairOf": trimmed.toLowerCase() } },
          weight: PEOPLE_DEPT_LEADERSHIP_CHAIR_WEIGHT,
        },
        {
          filter: { term: { "leadership.chiefOf": trimmed.toLowerCase() } },
          weight: PEOPLE_DEPT_LEADERSHIP_CHIEF_WEIGHT,
        },
      ]
    : [];

  const baseQuery = { bool: predicate };
  const scoreFunctions = buildTopicScoreFunctions(plan);
  const prominenceFunctions = buildProminenceFunctions(plan);
  // Inner scoring: topic shape wraps `baseQuery` in the multiplicative
  // attribution + productivity + sparse-decay function_score; dept shape
  // (when the leadership boost is on) wraps it in its own multiplicative
  // leadership factor; every other shape uses the plain bool.
  const innerScoringQuery =
    applyTopicTemplate && scoreFunctions.length > 0
      ? {
          function_score: {
            query: baseQuery,
            functions: scoreFunctions,
            score_mode: "multiply",
            boost_mode: "multiply",
          },
        }
      : applyDeptLeadershipBoost
        ? {
            function_score: {
              query: baseQuery,
              functions: deptLeadershipFunctions,
              score_mode: "max",
              boost_mode: "multiply",
            },
          }
        : baseQuery;
  // Outer scoring: the additive prominence function_score wraps the inner
  // score for all v3 shapes (#513 + the §5.4 topic follow-up).
  return prominenceFunctions.length > 0
    ? {
        function_score: {
          query: innerScoringQuery,
          functions: prominenceFunctions,
          score_mode: "sum",
          boost_mode: "multiply",
        },
      }
    : innerScoringQuery;
}

/** The stored fields the hit mapper in `lib/api/search.ts` reads; each flag adds only what it uses. */
function buildSourceFields(plan: PeopleSearchPlan): string[] {
  const {
    opts,
    includeMostRecentPub,
    includeLastName,
    reasonFromDoc,
    conceptDepthAlpha,
    conceptHint,
    meshDescendantUis,
    clinicalReasonOn,
    clinicalMeshOn,
    trialEvidenceOn,
  } = plan;
  return [
    "cwid",
    "slug",
    "preferredName",
    "primaryTitle",
    "primaryDepartment",
    "deptName",
    "divisionName",
    // Non-WCMC institution on the result card (#2713) — omit-on-empty in the doc.
    "primaryOrgCode",
    "personType",
    "publicationCount",
    "grantCount",
    "hasActiveGrants",
    // Avatar gate — `false` emits "" so the card skips the directory request.
    "hasHeadshot",
    "publicationMeshUi",
    // #1959 — the gate-dropped ancestors of the field above, requested ONLY when
    // a descriptor with descendants resolved (the necessary condition for the
    // provenance `narrower` branch, and so for the only predicate that reads
    // it), so every other search keeps today's `_source` shape.
    ...(meshDescendantUis.length > 1 ? ["publicationMeshUiBelowThreshold"] : []),
    // #824 follow-up — the topic-slug rollup, so the topic-reason match and the
    // humanized-areas fallback can read the scholar's areas without a highlight
    // round-trip.
    "areasOfInterest",
    // People-tab "concepts" hint — the scholar's top MeSH descriptor labels,
    // requested only when SEARCH_PEOPLE_CONCEPT_HINT is on so the off path
    // keeps today's `_source` shape (no extra field).
    ...(conceptHint ? ["topMeshTerms"] : []),
    // Search reason-from-doc — the precomputed per-concept distinct-pub counts,
    // requested only when the flag is on, a concept resolved, AND this call
    // actually builds the reason line (`!skipReasonAgg`). On B's fast first
    // paint (`skipReasonAgg`) the field is unused, so it's not shipped; the off
    // path keeps today's `_source` shape. The count is then an O(1) `_source`
    // lookup instead of a publications-index agg.
    ...((reasonFromDoc && opts.skipReasonAgg !== true) || conceptDepthAlpha > 0
      ? ["meshSubtreeCounts"]
      : []),
    // #1366 — the precomputed method-family reason-line count, requested only
    // when this call builds the reason lines (`!skipReasonAgg`). An O(1)
    // `_source` lookup (no agg). The research-area sibling (`areaCounts`) is no
    // longer read here — #2071 (E1b) moved it to a query-time aggregation
    // (`areaCountsByCwid`), so it is never fetched.
    ...(opts.skipReasonAgg !== true ? ["methodFamilyCounts"] : []),
    // POPS clinical fields — the matchable specialty set + the board-cert-only
    // subset (for the `boardCertified` label), requested ONLY when
    // SEARCH_PEOPLE_CLINICAL_FN is on so the off path keeps today's `_source`
    // shape. Drives the `clinical:exact` evidence below.
    // #1367 Gap 2 — `clinicalExpertise` (raw POPS `problem_procedure` strings) is
    // now ALSO returned here, same gate: it previously fed only the query-time
    // ranking boost/multi_match and was never read back, but the clinical-
    // expertise fold-in needs it to run `clinicalExpertiseMatch` below.
    ...(clinicalReasonOn ? ["clinicalSpecialties", "clinicalBoardSet", "clinicalExpertise"] : []),
    // #1836 — the per-specialty disease anchors, requested ONLY when the
    // mesh-anchor flag is on so every other caller keeps today's `_source`
    // shape. Drives the `clinicalMeshMatch` evidence fallback below.
    ...(clinicalMeshOn ? ["clinicalAnchors"] : []),
    // #1367 Gap 1 — the clinical evidence line's on-topic pub count + its
    // eligible-pool denominator, requested ONLY when SEARCH_PEOPLE_CLINICAL_FN
    // is on (same gate as `clinicalSpecialties`/`clinicalBoardSet` above, since
    // either the exact-match or the mesh-match clinical path can use them) so
    // the off path keeps today's `_source` shape. DISPLAY-ONLY.
    ...(clinicalReasonOn ? ["clinicalOnTopicCounts", "meshTaggedPubCount"] : []),
    // Per-trial MeSH sets for the card's "Clinical research · N trials" chip.
    ...(trialEvidenceOn ? ["trialMesh"] : []),
    // D1 (sponsor recency) — the scholar's most-recent pub date, requested ONLY when the
    // sponsor recency path asks for it, so every other caller keeps today's `_source` shape.
    // Already stored + used for the recentPub sort/filter; this only projects it back.
    ...(includeMostRecentPub ? ["mostRecentPubDate"] : []),
    // Sponsor last-name sort — the ETL surname key, requested ONLY when a caller asks, so every
    // other caller keeps today's `_source` shape. Already stored + used for the A–Z sort/prefix
    // filter; this only projects it back.
    ...(includeLastName ? ["lastNameSort"] : []),
  ];
}

/** Highlighting for the self-reported snippet. */
function buildHighlight(plan: PeopleSearchPlan): Record<string, unknown> {
  const { opts, demoteGeneric, contentQuery, matchAwareContext, applyTopicTemplate } = plan;
  // #1351 — the resolved MeSH descriptor name, highlighted in the bio snippet
  // (see `highlight` below). Topic template only, and only for a resolution the
  // concept machinery would admit (unambiguous, matched form long enough). Not
  // under `exact` scope (#1951: a MeSH label is the concept, not the wording).
  // Empty ⇒ the highlight body is unchanged.
  const descriptorName = (opts.meshDescriptorName ?? "").trim();
  const bioConceptTerm =
    descriptorName &&
    applyTopicTemplate &&
    opts.scope !== "exact" &&
    !opts.meshAmbiguous &&
    (opts.meshMatchedFormLength ?? 0) >= MESH_MIN_MATCHED_FORM_LEN
      ? descriptorName
      : "";

  return {
    // The card's only highlight surface is the self-reported snippet fallback,
    // so only the three self-reported fields are highlighted. (The #702
    // pub-evidence / detection-field widening fed the now-removed
    // `pubHighlight` / `matchedOnFields` card surfaces; the per-row reason line
    // is driven by the `reasonCounts` aggregation below, not by highlighting.)
    //
    // #824 follow-up — when the match-aware snippet is active (`matchAwareContext`
    // set), the raw `areasOfInterest` highlight is REPLACED by the server-built
    // humanized "areas" evidence kind (`buildHitEvidenceInput` below). We must
    // NOT request its highlight then: the flattened fragment is a raw
    // `under_score` slug dump, and leaving it on lets that ugly slug line win
    // over the humanized areas evidence. `overview` (real bio sentence) stays
    // highlighted — it's the desired snippet above the areas fallback.
    fields: {
      preferredName: {},
      ...(matchAwareContext ? {} : { areasOfInterest: {} }),
      // #824 follow-up Phase 1 — under the ResultEvidence model the bio
      // snippet is trimmed to the first MATCHING SENTENCE (handoff Case D), so
      // ask OpenSearch for a larger single fragment instead of the default
      // ~100-char one that cuts mid-word.
      overview: { fragment_size: 320, number_of_fragments: 1 },
      // MATCHA_GLOSS_INWORDS used to highlight the gloss here, on the person-level
      // `publicationTitles` rollup. REMOVED: that field is every title the scholar has, so a mark
      // proved only "this word appears somewhere in this person's corpus" — ~50% of fragments
      // cited an off-concept paper. The evidence now rides `fetchKeyPaper`, whose admission is
      // already `wcmAuthorCwids = cwid` AND `meshDescriptorUi ∈ descendants`, making "on-concept"
      // structural rather than measured. See docs/2026-07-24-matcha-inwords-descendants-redesign-spec.md.
    },
    // Issue #692 — when demoting, restrict highlighting to the content query
    // so stripped generics ("Research") are never <mark>-ed. Without this the
    // discount clause's full query would still drive highlights. Omitted when
    // not demoting, so the default-off highlight body is unchanged.
    //
    // #1351 — when the query resolved to a MeSH descriptor, ALSO mark the concept
    // term in the bio, so a bio carrying "Pharmacogenetics" verbatim is marked on
    // a "pharmacogenomics" search. Highlight-only: `body.query` / rank unchanged.
    // The literal clause is the same multi_match the #692 path uses.
    ...(demoteGeneric || bioConceptTerm.length > 0
      ? {
          highlight_query: (() => {
            const literal = {
              multi_match: {
                query: contentQuery,
                // Mirror the `fields` set above — drop areasOfInterest when the
                // match-aware snippet replaces it with humanized areas (#824).
                fields: matchAwareContext
                  ? ["preferredName", "overview"]
                  : ["preferredName", "areasOfInterest", "overview"],
                type: "best_fields",
                operator: "or",
              },
            };
            return bioConceptTerm.length > 0
              ? { bool: { should: [literal, { match_phrase: { overview: bioConceptTerm } }] } }
              : literal;
          })(),
        }
      : {}),
    pre_tags: ["<mark>"],
    post_tags: ["</mark>"],
  };
}

/** Total only, over the same predicate as {@link buildPeopleSearchBody}. */
export function buildPeopleCountBody(
  plan: PeopleSearchPlan,
  lookups: PeopleSearchLookups,
  escalated: boolean,
): Record<string, unknown> {
  return {
    size: 0,
    track_total_hits: true,
    query: { bool: buildPredicate(plan, lookups, escalated) },
  };
}

/** The full search request: one page of hits, facet counts and highlights. */
export function buildPeopleSearchBody(
  plan: PeopleSearchPlan,
  lookups: PeopleSearchLookups,
  escalated: boolean,
): Record<string, unknown> {
  const { opts, page, effectivePageSize, sort, applyTopicTemplate } = plan;
  const predicate = buildPredicate(plan, lookups, escalated);
  const axes = buildUserAxes(plan);
  const { userAxisFilters } = axes;
  const { peopleTopicFields, peopleDefaultFields } = fieldLadders(plan);

  const sortClause: Record<string, "asc" | "desc">[] = [];
  if (sort === "lastname") {
    // Issue #82 — preferredName is "Given Last", so its keyword sort is
    // by first name. The dedicated lastNameSort keyword on each doc
    // carries the lowercased surname (suffix-stripped) for true A–Z
    // ordering by last name.
    sortClause.push({ lastNameSort: "asc" });
  } else if (sort === "recentPub") {
    sortClause.push({ mostRecentPubDate: "desc" });
  }
  // 'relevance' uses default _score sort.

  return {
    from: page * effectivePageSize,
    size: effectivePageSize,
    // Perf — return only the scalars the People hit mapper reads (verified
    // against the `Hit._source` type + the mapper below). Without this,
    // OpenSearch ships the entire `_source` per hit (incl. concatenated
    // abstracts) only to be discarded. Highlight fragments arrive on
    // `hit.highlight`, independent of `_source`, so they are unaffected.
    _source: buildSourceFields(plan),
    // OpenSearch's default cap of 10000 short-circuits the total counter
    // and would make the subhead read "10,000 publications" even when
    // there are 90k. Costs more on truly broad queries but the people
    // index is small (~9k docs) so the impact is negligible.
    track_total_hits: true,
    // Issue #310 — the scoring query is the plain bool for every shape except the
    // v3 topic template, which wraps it in the multiplicative function_score.
    // Aggregations keep using the un-scored `must` (counts don't need scoring).
    query: buildScoringQuery(plan, predicate),
    // MATCHA_GLOSS_RERANK — optional gloss re-ranker. `rescore` re-orders the top
    // `window_size` hits by BM25(gloss) over the shape's content fields. NOTE: on a MULTI-SHARD
    // index this is NOT recall-neutral — the rescore runs per shard BEFORE the coordinator merges
    // to the global `size`, so λ changes which docs surface (2026-07-22 eval: churn confined to
    // the ungraded deep tail). `window_size` spans the caller's full pool depth (`rescoreWindow`,
    // = spine TERM_DEPTH). Absent/blank `rescoreQuery` ⇒ empty spread ⇒ the /search body is
    // byte-identical to today.
    ...(opts.rescoreQuery && opts.rescoreQuery.trim().length > 0
      ? {
          rescore: {
            window_size: Math.max(
              opts.rescoreWindow ?? 0,
              page * effectivePageSize + effectivePageSize,
            ),
            query: {
              rescore_query: {
                multi_match: {
                  query: opts.rescoreQuery.trim(),
                  fields: applyTopicTemplate ? peopleTopicFields() : peopleDefaultFields(),
                  type: "best_fields",
                  operator: "or",
                },
              },
              query_weight: 1,
              rescore_query_weight: opts.rescoreWeight ?? 1,
              score_mode: "total",
            },
          },
        }
      : {}),
    // User-axis filters live here so aggregations see the unfiltered hit
    // set and can compute excluding-self counts. Hits returned by the
    // main response still respect every active filter (post_filter is
    // applied after aggregation but before hit emission).
    ...(userAxisFilters.length > 0 ? { post_filter: { bool: { filter: userAxisFilters } } } : {}),
    ...(sortClause.length > 0 ? { sort: sortClause } : {}),
    // Spine fan-out breaker — `skipFacetAggs` (default off) gates the facet aggs OFF
    // for callers that discard them (the sponsor-match spine). When off, `{ aggs }`
    // spreads the SAME `aggs` key at this exact position, so the serialized /search
    // body is byte-identical to today; when on, `aggs` is absent and OpenSearch runs
    // none of the nine People-index facet aggregations (the accumulated per-request
    // heap the spine's burst tripped the parent breaker on).
    ...(opts.skipFacetAggs ? {} : { aggs: buildFacetAggs(plan, axes, predicate.filter) }),
    highlight: buildHighlight(plan),
  };
}
