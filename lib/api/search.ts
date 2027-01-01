/**
 * Search API — pure-function handlers (production-extractable per Q1').
 *
 * The Next.js route handlers in /api/search/* are thin delegators to these
 * functions. Per-field boost weights live in lib/search.ts.
 *
 * Sort options per spec lines 194, 202:
 *   People:       Relevance (default) | Last name (A–Z) | Most recent publication
 *   Publications: Relevance (default) | Year (newest first) | Citation count
 *
 * Filters per spec lines 195, 203:
 *   People:       person type, department, hasActiveGrants
 *   Publications: year range
 *
 * Default-result filtering: every active scholar is included by default so
 * the directory headline count (#152) matches the real population. Callers
 * can opt back into the `isComplete: true` cull by passing
 * `filters.includeIncomplete = false` explicitly; current callers (the /search
 * page and /api/search) leave it unset.
 */
import { cache } from "react";
import type { AuthorRole } from "@/lib/search-index-docs";
import { prisma } from "@/lib/db";
import { loadMatchaTools } from "@/lib/api/matcha-tools";
import type { MatchaToolFact } from "@/lib/edit/matcha-person-facts";
import { profilePath } from "@/lib/profile-url";
import { isPubliclyDisplayed, publicRoleWhere } from "@/lib/eligibility";
import { fetchAuthorBylineForPmids, fetchWcmAuthorsForPmids } from "@/lib/api/topics";
import { cachedReasonAgg, reasonAggKey } from "@/lib/api/reason-agg-cache";
import { isMethodPagesEnabled } from "@/lib/profile/methods-lens-flags";
import {
  loadFamilyOverlayGate,
  isFamilyPubliclyVisible,
  type FamilyOverlayGate,
} from "@/lib/api/methods-overlay";
import { supercategoryLabel } from "@/lib/methods/supercategory-labels";
import { methodFamilyPath } from "@/lib/method-url";
import {
  getMentoringPmidBuckets,
  EMPTY_MENTORING_BUCKETS,
  type MentoringProgramKey,
} from "@/lib/api/mentoring-pmids";
import {
  capFill,
  chooseKindOrder,
  classifyQueryShape,
  dedupeFirstByKey,
  plausibilityHits,
  promoteStartsWith,
  tiebreakPeople,
  tryFullNameCarveOut,
  type RankingSources,
} from "@/lib/api/search-ranking";
import {
  MESH_ESCALATION_THRESHOLD,
  PEOPLE_INDEX,
  CONCEPT_CONCENTRATION_MIN_PUBS,
  concentrationScore,
  FUNDING_INDEX,
  PUBLICATION_FIELD_BOOSTS,
  PUBLICATIONS_INDEX,
  PUBLICATIONS_RESTRUCTURED_MSM,
  searchClient,
} from "@/lib/search";
import type { MeshConceptCandidate, MeshResolution } from "@/lib/api/search-taxonomy";
import { descriptorLabelsForUis, suggestMeshConcepts } from "@/lib/api/search-taxonomy";
import {
  computeMatchProvenance,
  type MatchProvenance,
} from "@/lib/api/match-provenance";
import {
  resolveConceptMode,
  resolveFundingMeshGateField,
  resolvePeopleMethodToolsWeight,
  resolvePubFacetSplit,
  resolvePubRecencyMode,
  resolvePublicationDepartmentFilter,
  resolveConceptConcentrationAlpha,
  resolveSearchPubInstitutionFacet,
  resolveSearchPubsTranslationalStageFacet,
  resolveFundingConceptGrants,
  type PubRecencyMode,
} from "@/lib/api/search-flags";
import { investigatorGrantMatchCounts } from "@/lib/api/search-funding";
import {
  TRANSLATIONAL_STAGES,
  isTranslationalStage,
  type TranslationalStage,
} from "@/lib/translational-stage";
import {
  type ResultEvidence,
} from "@/lib/api/result-evidence";
import { searchHref } from "@/lib/search/query-url";
import {
  buildTypoFuzzyClause,
  TYPO_FUZZY_PARAMS,
  typoFallbackFields,
  type TypoFallbackMode,
  withTypoFallback,
} from "@/lib/api/search-typo-fallback";
import { PUBLIC_DEPARTMENT_WHERE, PUBLIC_DIVISION_WHERE } from "@/lib/non-academic-units";

import {
  buildPeopleCountBody,
  buildPeopleSearchBody,
  demoteScoringClause,
  PAGE_SIZE,
  planPeopleSearch,
  type PeopleSearchLookups,
  type PeopleSearchPlan,
  type SearchPeopleCoreOpts,
} from "@/lib/api/search-people-query";
import {
  emptyPeopleResult,
  provenanceOf,
  shapePeopleResult,
  taggedCountFromDoc,
  type PeopleHitLookups,
  type RawPeopleHit,
  type RawPeopleResponse,
  type ReasonCounts,
} from "@/lib/api/search-people-hits";

export {
  humanizeAreaSlug,
  pickMatchedAreaIndex,
  reorderByConceptDepth,
  taggedCountFromDoc,
} from "@/lib/api/search-people-hits";
export {
  buildAreaBoostFunctions,
  LEXICAL_ADMIT_CLAUSE,
  MESH_ADMIT_CLAUSE,
  PI_MIN_CEILING,
  PI_MIN_FLOOR,
  researchTypeFilterClause,
} from "@/lib/api/search-people-query";

// #1881 — Topic id→label map for the humanized research-areas fallback. It is
// deploy-stable reference data loaded on every match-aware people search;
// `searchPeople` runs up to 2× per SSR render, so react `cache()` collapses the
// duplicate full-table reads to one Prisma round-trip per request.
const loadTopicLabelMap = cache(async (): Promise<Map<string, string>> => {
  const rows = await prisma.topic.findMany({ select: { id: true, label: true } });
  return new Map(rows.map((r) => [r.id, r.label]));
});

export type PeopleSort = "relevance" | "lastname" | "recentPub";
/**
 * Pub-tab sort options.
 *
 * Issue #259 §1.8 replaces the original `year` / `citations` options with
 * `impact` (doc-level MAX `impactScore` desc) and `recency` (`year` desc,
 * tiebreak on `dateAddedToEntrez`). The §1.8 options only render in the
 * UI when `SEARCH_PUB_TAB_IMPACT=on`; under flag-off the dropdown surfaces
 * `year` / `citations` as before. Both sets are accepted by
 * `searchPublications` regardless of flag state so saved URLs and the
 * cross-tab transition window keep working.
 */
export type PublicationsSort =
  | "relevance"
  | "year"
  | "citations"
  | "impact"
  | "recency";

/**
 * Issue #8 / #9 — multi-select facets. All filter axes are now arrays so a
 * single URL can carry e.g. `personType=full_time_faculty&personType=affiliated_faculty`,
 * which is OR'd within the group and AND'd across groups in OpenSearch.
 *
 * `deptDiv` values are the composite key emitted by the ETL: a bare
 * `${deptCode}` for dept-only rows, `${deptCode}--${divCode}` for division
 * rows, or `name:${deptName}` for the long-tail of scholars without an FK.
 *
 * `activity` is a small enum: `has_grants` filters `hasActiveGrants:true`,
 * `recent_pub` filters `mostRecentPubDate >= now-2y`. Multi-select within
 * the group is OR (matches the mockup checkboxes).
 */
export type ActivityFilter = "has_grants" | "recent_pub";

/**
 * Issue #233 — Principal Investigator facet. Single-select radio in the
 * People-tab sidebar. Definitions are locked in `.planning/drafts/SPEC-pi-facet.md`.
 *   - `any`    : ≥1 grant with role in ('PI','PI-Subaward','Co-PI'), any date
 *   - `active` : ≥1 currently-active (NCE grace) PI/PI-Subaward/Co-PI grant that
 *                is not a training-only mechanism
 *   - `multi`  : ≥N grants meeting the `active` criteria (N = piMin)
 *
 * `Co-PI` is InfoEd's NON-CONTACT PD/PI — the other principal investigator on an
 * NIH multiple-PI award — so it carries principal-investigator standing and counts
 * here. The membership test is `isPiRole` in `lib/funding-roles.ts`, applied at
 * index time in `lib/search-index-docs.ts`.
 *
 * ⚠ `multi` here means MULTI-GRANT (this scholar leads ≥N active awards). It has
 * nothing to do with the funding index's `FundingRoleBucket` value "Multi-PI",
 * which means one award has ≥2 PD/PIs. Different feature, different axis; the
 * "Multi-grant PI" facet labels below belong to THIS one.
 */
export type PiFilter = "any" | "active" | "multi";

export type PeopleFilters = {
  /** Composite dept/division keys. */
  deptDiv?: string[];
  personType?: string[];
  activity?: ActivityFilter[];
  /**
   * #2300 — direct copy of `Scholar.hasClinicalProfile`. Single boolean
   * checkbox facet (closer in shape to `activity`'s `hasActiveGrants` boolean
   * than to `personType`'s multi-select keyword). Gated behind
   * `SEARCH_PEOPLE_CLINICAL_RANK_FACETS`: accepted regardless of the flag,
   * but a no-op (no clause, no facet) while it's off / pre-reindex.
   */
  isClinical?: boolean;
  /**
   * #2300 — direct copy of `Scholar.professorialRank` ('Assistant Professor'
   * | 'Associate Professor' | 'Professor'). Multi-select keyword facet, same
   * shape as `personType`. Gated behind `SEARCH_PEOPLE_CLINICAL_RANK_FACETS`
   * (same flag + no-op posture as `isClinical`).
   */
  professorialRank?: string[];
  /**
   * #2306 — "Early Stage Investigator" (labeled that way in every
   * human-facing surface; `earlyStageInvestigator` is the param name so no
   * bare "ESI" ever appears in a URL). Backed by the index-doc-only
   * `esiEligible` field (`lib/search-index-docs.ts`'s
   * `loadEsiEligibilityByCwid`, reusing `deriveGrantSignals` from
   * `lib/api/match-researchers.ts` UNCHANGED). Single boolean checkbox facet,
   * same shape as `isClinical`. Gated behind its OWN flag,
   * `SEARCH_PEOPLE_ESI_FACET` — an independent kill switch from
   * `SEARCH_PEOPLE_CLINICAL_RANK_FACETS` because this derivation is novel and
   * riskier than the two direct-column facets above. Accepted regardless of
   * the flag, but a no-op (no clause, no facet) while it's off / pre-reindex.
   */
  earlyStageInvestigator?: boolean;
  /**
   * Institution facet — direct copy of `Scholar.primaryOrgCode` (ED
   * `weillCornellEduPrimaryOrganization` code: WCMC, HSS, MSKCC, NYP, ...).
   * Multi-select keyword facet, same shape as `professorialRank`. Gated behind
   * `SEARCH_PEOPLE_INSTITUTION_FACET`: accepted regardless of the flag, but a
   * no-op (no clause, no facet) while it's off / pre-reindex.
   */
  institution?: string[];
  /** Research type facet — "lab" / "clinical" (lib/research-type.ts), multi-select
   *  "any of". No-op while `SEARCH_PEOPLE_RESEARCH_TYPE_FACET` is off. */
  researchType?: string[];
  /** Issue #233 — Principal Investigator facet. Absent = "no filter". */
  pi?: PiFilter;
  /** Issue #233 — threshold for `pi=multi`. Clamped to [PI_MIN_FLOOR,
   *  PI_MIN_CEILING] by the caller; out-of-range URL values are accepted
   *  permissively (saved bookmarks with stale ceilings should still return
   *  the highest-defined bucket, not an empty set). */
  piMin?: number;
  /**
   * Sparse-profile cull. Default (undefined) includes every active scholar
   * — the directory baseline (#152). Pass `false` to opt back into the old
   * "isComplete only" behaviour (overview + ≥3 pubs + active grant).
   */
  includeIncomplete?: boolean;
};

export type WcmAuthorRole = "first" | "senior" | "middle";

export type PublicationsFilters = {
  yearMin?: number;
  yearMax?: number;
  publicationType?: string;
  /** Multi-select journal title (verbose form, exact match). */
  journal?: string[];
  /** Multi-select WCM author position role. OR within group. */
  wcmAuthorRole?: WcmAuthorRole[];
  /** Issue #88 — multi-select WCM author CWID. OR within group. */
  wcmAuthor?: string[];
  /** Issue #837 — multi-select WCM-author department key. OR within group.
   *  Values are the composite key emitted by the search-index ETL onto
   *  `wcmAuthorDepartments`: a bare `${deptCode}` (FK-resolved), or a
   *  `name:${deptName}` long-tail key for scholars without an FK code.
   *  Only honored when `SEARCH_PUB_DEPARTMENT_FILTER` is on. */
  department?: string[];
  /** Institution facet — multi-select on `wcmAuthorInstitutions` (union of the
   *  displayable WCM authors' `Scholar.primaryOrgCode`: WCMC, HSS, MSKCC, ...).
   *  Accepted regardless of `SEARCH_PUB_INSTITUTION_FACET`; a no-op (no clause,
   *  no facet) while it's off / pre-reindex. */
  institution?: string[];
  /** Translational stage facet — multi-select on the pub doc's
   *  `translationalStage` keyword ("T0" | "T1" | "T2" | "T3-4",
   *  lib/translational-stage.ts). OR within group. Ignored (no clause, no
   *  facet) while `SEARCH_PUBS_TRANSLATIONAL_STAGE_FACET` is off; values
   *  outside the four stages are dropped. */
  translationalStage?: string[];
  /** Mentoring activity facet. Multi-select on the mentee's program at time
   *  of mentorship: 'md' (AOC + AOC-2025), 'mdphd' (MD-PhD), 'ecr' (Early
   *  Career Researcher). Selecting one or more buckets restricts results to
   *  publications co-authored between a known mentor and a mentee in any of
   *  the chosen programs. Empty array (or undefined) disables the filter. */
  mentoringPrograms?: MentoringProgramKey[];
  /** Show only publications tagged with ≥1 MeSH descriptor (#396). When true,
   *  `searchPublications` adds a HARD `{ exists: { field: "meshDescriptorUi" } }`
   *  clause to the main `query.bool.filter` (NOT the post_filter / user-axis
   *  set), so the result set, total, badge, and all facet counts consistently
   *  reflect mesh-only. Only honored when `SEARCH_PUB_MESH_ONLY_FILTER` is on
   *  (the route/page drop it otherwise, so a stale `?searchMode=mesh-only` is
   *  inert). */
  meshOnly?: boolean;
};

export type PeopleHit = {
  /**
   * OpenSearch BM25 `_score` for this hit (#1329). Query-scaled and NOT
   * cross-query comparable — consumers normalize per query (÷ the query's
   * max). Surfaced raw; result ordering is unchanged. Absent when OpenSearch
   * returned no score for the hit.
   */
  relevanceScore?: number;
  cwid: string;
  slug: string;
  preferredName: string;
  primaryTitle: string | null;
  primaryDepartment: string | null;
  /** FK-resolved department name (preferred) or free-text fallback. */
  deptName: string | null;
  divisionName: string | null;
  /** `Scholar.primaryOrgCode` (bare ED code; omit-on-empty in the doc). The
   *  result card prints the non-WCMC institution after the department line. */
  primaryOrgCode?: string | null;
  roleCategory: string | null;
  pubCount: number;
  /** The scholar's method-INDEXED publication count — the union of the publicly-visible
   *  method families' member PMIDs (see {@link methodIndexedPubCounts}), and the honest
   *  denominator for a METHOD evidence line. Method extraction is post-2020 by design, so
   *  the eligible pool is a fraction of `pubCount` and dividing by `pubCount` understates
   *  the share by ~30× on a long career.
   *
   *  ABSENT WHEN IT CANNOT BE COMPUTED EXACTLY — no method family resolved, the scholar is
   *  in none of them, or a gate-visible family carries a null `pmids` (the nullable column
   *  is backfilled by the full-replace ETL). The renderer must degrade to the count alone,
   *  never fall back to `pubCount`: an under-counted denominator inflates the percentage,
   *  and that is a worse claim than no percentage. */
  methodPubCount?: number;
  /** Clinical research — how many of the scholar's PI trials are tagged within the
   *  resolved MeSH concept (SEARCH_PEOPLE_TRIAL_EVIDENCE). Absent when none. */
  trialMatchCount?: number;
  /** D1 (sponsor recency) — the scholar's most-recent publication YEAR, from the precomputed
   *  `mostRecentPubDate`. Present only under `includeMostRecentPub` (the sponsor recency path);
   *  absent for every other caller, so the hit shape is unchanged. Feeds `recencyWeight` and D8's
   *  "latest YYYY". */
  mostRecentYear?: number | null;
  /** The ETL-derived surname sort key (lowercased, suffix-stripped — see the `lastNameSort`
   *  sort/prefix uses below). Present only under `includeLastName` (the sponsor last-name sort);
   *  absent for every other caller, so the hit shape is unchanged. Projected rather than derived
   *  from `preferredName` because splitting a display name on whitespace mis-handles suffixes,
   *  particles and postnominals — the ETL already resolved that. */
  lastNameSort?: string | null;
  grantCount: number;
  hasActiveGrants: boolean;
  /** #1412 — this scholar's count of grants matching the query, from ONE page-level
   *  funding agg (replaces the per-card `/api/scholar/[cwid]/grants` fan-out). Present
   *  only with a non-empty query and a matching grant;
   *  gates the card's Funding evidence row + supplies its `N of M` summary. The top-N
   *  records stay lazy (fetched from `/grants` on expand). Absent ⇒ no Funding row. */
  grantMatchCount?: number;
  /** #1732 — HOW MANY of `grantMatchCount` were admitted by the CONCEPT axis (tagged with
   *  the resolved descriptor) rather than by a literal text hit. Only meaningful with
   *  `grantMatchCount`, and `0` whenever the concept axis is off or nothing resolved.
   *
   *  A COUNT, not a boolean, and deliberately so. The funding query is an OR — text OR
   *  concept — so `grantMatchCount` alone can never caption "tagged <Concept>": it counts
   *  grants that merely mention the query. This field's predecessor was
   *  `grantMatchTagged: boolean` (`taggedCount > 0`), and the card captioned the OR total
   *  with it, rendering "5 of 24 grants tagged Immunoconjugates" for a scholar with ONE
   *  tagged grant — the other four were text mentions, and two PROSTATE awards outranked
   *  the tagged one. See #1732.
   *
   *  `grantMatchTaggedCount` and `grantMatchCount - grantMatchTaggedCount` PARTITION the
   *  matched set (tagged vs mention-only). The card renders both clauses, and they add up. */
  grantMatchTaggedCount?: number;
  /** #2018/E2 — the DENOMINATOR `grantMatchCount` is a subset of: every funding-index
   *  project this scholar is an investigator on, from the same aggregation and therefore
   *  the same population (coreProjectNum-grouped, suppression-filtered).
   *
   *  The card used to divide by `grantCount`, which is the people doc's `s.grants.length`
   *  (`lib/search-index-docs.ts:1385`) — raw Grant rows, neither grouped nor suppressed.
   *  Measured on staging: one scholar rendered "of 127" against a searchable population of
   *  117, so the fraction stated a share of a set the numerator was never drawn from.
   *  Emitted alongside `grantMatchCount`, i.e. only for a scholar with ≥1 match. */
  grantIndexedCount?: number;
  identityImageEndpoint: string;
  /**
   * #1366 — the STACKED evidence lines (method / concept / research-area as
   * first-class peers, each "N of M publications"; keyword fallback; clinical an
   * independent label-only line), selected by one precedence function (see
   * `lib/api/result-evidence.ts`). `searchPeople` always emits at least one line
   * (the ladder terminates in `{ kind: "none" }`); optional on the type so
   * hand-built hits may omit it. Serializable.
   */
  evidenceLines?: ResultEvidence[];
};


/**
 * Issue #967 — a single representative publication surfaced inside a People
 * reason line. Drawn from a `top_hits` sub-agg on the publications index (the
 * same aggregation that computes the reason count), so there is no people-index
 * field and no reindex. `titleHtml` is the title with the literal query wrapped
 * in `<mark>` when it appears there (the card renders it via `HighlightedSnippet`);
 * it is absent on a descriptor-tagged match whose title carries no literal term,
 * in which case the card renders the plain `title`.
 */
export type RepresentativePub = {
  pmid: string;
  title: string;
  titleHtml?: string;
  year?: number | null;
  /** The venue. Indexed and read by the Publications tab all along (`lib/search.ts`), just never
   *  selected into this path's `_source` — so a representative paper could be named and dated but
   *  not placed. OPTIONAL and omitted-when-absent, not `?? null`: an always-present key would break
   *  `search-fetch-key-paper.test.ts`'s `toEqual`, which fails on an extra defined property. */
  journal?: string;
  /** THIS SCHOLAR's authorship role on this paper — not the paper's. Resolved from the nested
   *  `wcmAuthors` entry whose `cwid` is the person we fetched for, which is the only way to say
   *  "last author" about a person rather than about a paper.
   *
   *  ABSENT means unknown, and absent is the honest answer for every document indexed before the
   *  reindex that adds `wcmAuthors.role`. Never render absent as "middle author" — that would turn
   *  "we do not know" into a claim, on the strength of a stale document. */
  role?: AuthorRole;
};

/** The shape of a reason filter's optional `top` (top_hits) sub-agg. */
type ReasonTopHitsAgg = {
  top?: {
    hits?: {
      hits?: Array<{
        _source?: {
          pmid?: string | number;
          title?: string;
          year?: number | null;
          journal?: string | null;
          /** Only selected by `fetchKeyPaper`. The inline reason-agg's `top_hits` does not ask for
           *  it, so on that path it is absent and `role` is simply never emitted. */
          wcmAuthors?: Array<{ cwid?: string; role?: string } | null> | null;
        };
        highlight?: { title?: string[] };
      }>;
    };
  };
};

/**
 * Rep-papers disclosure — map every hit in a reason filter's `top` (top_hits)
 * sub-agg to a {@link RepresentativePub} (pmid/title/year/titleHtml), dropping any
 * hit that lacks a pmid/title, and keep at most `limit` (3). Empty / absent
 * sub-agg ⇒ `[]`. Used by the evidence model (the disclosure shows up to 3
 * representative papers).
 */
const AUTHOR_ROLES: readonly string[] = ["sole", "first", "last", "middle"];

/** `_source` is whatever the index happens to hold, which is a trust boundary: an old document, a
 *  half-finished reindex, or a hand-patched doc can carry anything. Unrecognised ⇒ undefined ⇒
 *  "unknown", which renders as nothing. Never coerce it into a role. */
function toAuthorRole(v: unknown): AuthorRole | undefined {
  return typeof v === "string" && AUTHOR_ROLES.includes(v) ? (v as AuthorRole) : undefined;
}

/** `forCwid` — resolve each paper's authorship role FOR THAT PERSON from the nested `wcmAuthors`.
 *  Omitted (the inline reason-agg path) ⇒ no `role`, because that agg does not select the field and
 *  guessing from a paper-level signal is the mis-attribution this whole change exists to avoid. */
export function parseReasonTopHits(
  agg: ReasonTopHitsAgg | undefined,
  limit = 3,
  forCwid?: string,
): RepresentativePub[] {
  const hits = agg?.top?.hits?.hits ?? [];
  const out: RepresentativePub[] = [];
  for (const hit of hits) {
    const src = hit?._source;
    if (!src || src.pmid == null || !src.title) continue;
    const titleHtml = hit?.highlight?.title?.[0];
    const role = forCwid
      ? toAuthorRole((src.wcmAuthors ?? []).find((a) => a?.cwid === forCwid)?.role)
      : undefined;
    out.push({
      pmid: String(src.pmid),
      title: src.title,
      ...(titleHtml ? { titleHtml } : {}),
      ...(src.year != null ? { year: src.year } : {}),
      // Same omit-when-absent idiom as `year`/`titleHtml` above, and for a concrete reason: the
      // inline reason-agg's `top_hits` selects no `journal`, so on that path the key must simply
      // not exist rather than be a present-but-null.
      ...(src.journal ? { journal: src.journal } : {}),
      // Absent when: no `forCwid`, the field was not selected, or the document predates the
      // reindex. All three mean UNKNOWN, and unknown must not be rendered as "middle author".
      ...(role ? { role } : {}),
    });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * The scholar's METHOD-INDEXED publication count — the honest denominator for a
 * method evidence line, folded per cwid from `ScholarFamily` rows.
 *
 * WHY THIS EXISTS. The method line rendered "11 of 923 publications used AAV
 * gene-therapy vectors · 1.2%", where 923 is `publicationCount` — the scholar's
 * TOTAL authored output. Method extraction only covers 2020+ BY DESIGN, so the
 * eligible pool for that numerator was ~27 papers, not 923. The sentence therefore
 * divided a numerator drawn from one population by the size of another, and at 1.2%
 * the `COVERAGE_CUE_THRESHOLD` dim in `components/search/result-evidence.tsx` then
 * greyed out the scholar's strongest signal. 11 of 27 is 41%.
 *
 * SPS stores no method-eligible pub count anywhere — no column, no index field, no
 * ETL artifact stat. The one derivable denominator is the union of
 * `ScholarFamily.pmids` across the scholar's PUBLICLY-VISIBLE method families,
 * which is what this folds. A union and not a sum of `pmidCount`: one publication
 * can put a scholar in several families, and summing would double-count it into a
 * denominator larger than the pool.
 *
 * THE NULL GUARD IS THE LOAD-BEARING PART. `pmids` is `Json?` and NULLABLE
 * (prisma/schema.prisma — the column was ALTERed onto a populated table and is
 * backfilled by the full-replace ETL), so a row can be gate-visible and still carry
 * no member list. A cwid with ANY such row has an UNKNOWN union and gets NO
 * denominator at all — never a partial one. A silently-low denominator INFLATES the
 * percentage, which is a worse lie than the total-pubs bug this replaces: it would
 * turn a thin match into a headline. Absent ⇒ the renderer degrades to the count
 * alone ("11 publications used …", no share), which says less rather than wrong.
 *
 * Gate-filtered here rather than in SQL for the same reason the resolved-family
 * query is: `isFamilyPubliclyVisible` reads two overlay tables (#800 suppression,
 * #801 sensitivity) that have no FK onto `scholar_family`. A #801-sensitive family
 * must not even contribute its PMID count to a public surface.
 *
 * Pure (gate + rows in, counts out) so the null/partial cases are unit-testable
 * without a database.
 */
export function methodIndexedPubCounts(
  rows: ReadonlyArray<{
    cwid: string;
    supercategory: string;
    familyLabel: string;
    pmids: unknown;
  }>,
  gate: FamilyOverlayGate,
): Map<string, number> {
  const unions = new Map<string, Set<string>>();
  // Cwids whose union we cannot state exactly — see the null guard above.
  const unknown = new Set<string>();
  for (const row of rows) {
    if (!isFamilyPubliclyVisible(row.supercategory, row.familyLabel, gate)) continue;
    if (!Array.isArray(row.pmids)) {
      unknown.add(row.cwid);
      continue;
    }
    let s = unions.get(row.cwid);
    if (!s) {
      s = new Set<string>();
      unions.set(row.cwid, s);
    }
    // Stringified: the artifact writes PMIDs as JSON numbers in some loads and
    // strings in others, and a Set keyed on the raw value would count "33144353"
    // and 33144353 as two publications.
    for (const p of row.pmids) s.add(String(p));
  }
  const out = new Map<string, number>();
  for (const [cwid, s] of unions) {
    // An empty union is not a denominator — it is a 0 that would divide the share.
    if (unknown.has(cwid) || s.size === 0) continue;
    out.set(cwid, s.size);
  }
  return out;
}


/**
 * Search reason-from-doc (lazy key papers, §5) — fetch the single concept-tagged,
 * `<mark>`-highlighted representative publication for ONE scholar, on demand.
 *
 * This replaces the old up-front batched `top_hits` over all 20 page authors:
 * with the count now served from the people doc (D-exact), the initial concept
 * render issues NO publications-index query; the key paper is fetched only for the
 * cards the user actually views (the streamed card calls this on viewport-enter /
 * expand), so a handful of tiny size-1 searches replace one 20-bucket aggregation.
 *
 * Scoped to one scholar via `wcmAuthorCwids`, filtered to the resolved concept's
 * descendant set when present (the SAME subtree the count used), highlighting the
 * literal `contentQuery` exactly like the inline rep-pub did. Returns the same
 * `RepresentativePub` shape so the card patches it straight into the reason line.
 * Deduped + TTL-cached by `(cwid, concept|contentQuery)` so re-views / re-searches
 * are free; off the critical path, so a slow / failed fetch degrades to "no key
 * paper," never a blocked render.
 */
/** Key-paper disclosure ranking knobs — the owner's 60/40 relevance/recency blend
 *  (#1291 follow-up, replacing the relevance-first hard sort). Relevance is the
 *  BM25 `_score` normalized to the fetched pool; recency is a half-life decay on
 *  age; a small additive nudge lifts well-cited papers. All tunable here. */
const KEY_PAPER_RELEVANCE_WEIGHT = 0.6;
const KEY_PAPER_RECENCY_WEIGHT = 0.4;
const KEY_PAPER_RECENCY_HALF_LIFE_YEARS = 8; // a paper N years old scores 0.5^(N/8) on recency
const KEY_PAPER_IMPACT_MIN_CITATIONS = 50;
const KEY_PAPER_IMPACT_BOOST = 0.05;
// Two-concept pair — a `should` boost on the SECONDARY concept's subtree so papers tagged
// under both concepts fill the pool and lead the blend. A `terms` clause scores 1×boost
// (constant); 100 dwarfs any BM25 title score, so `rel` ≈ 1 for a co-tagged paper and
// ≈ 0 for the rest — and 0.6·rel beats 0.4·recency, so a co-tagged 2015 paper still
// outranks an untagged 2026 one. Ordering only, never admission: a scholar with zero
// co-tagged papers gets the same list as before.
const KEY_PAPER_SECONDARY_BOOST = 100;
/** How many keyword-ranked candidates to pull before the app-side blend re-rank. */
const KEY_PAPER_CANDIDATE_POOL = 50;

type KeyPaperHit = {
  _score?: number | null;
  _source?: { citationCount?: number | null; year?: number | null };
};

/**
 * Re-rank a pool of key-paper candidates by the owner's blend:
 *   blend = 0.6·relevanceNorm + 0.4·recency + (citationCount > 50 ? 0.05 : 0)
 * `relevanceNorm` = the hit's BM25 `_score` over the pool max (0..1, so the 0.6
 * weight is commensurate with the 0..1 recency term); `recency` = `0.5^(age/8)`.
 * A pool with no keyword signal (maxScore 0 — a concept filter with no literal
 * term matched) ranks purely by recency + the impact nudge. Pure + order-stable
 * (tiebreak citationCount desc, then original position) so it's unit-testable; the
 * caller shapes the top 3 via `parseReasonTopHits`. `nowYear` is injected (not
 * read from the clock) so the ranking is deterministic under test.
 */
export function rankKeyPaperHitsByBlend(hits: KeyPaperHit[], nowYear: number): KeyPaperHit[] {
  const maxScore = hits.reduce((m, h) => Math.max(m, h._score ?? 0), 0);
  const blend = (h: KeyPaperHit): number => {
    const rel = maxScore > 0 ? (h._score ?? 0) / maxScore : 0;
    const year = h._source?.year ?? null;
    const rec =
      year != null
        ? Math.pow(0.5, Math.max(0, nowYear - year) / KEY_PAPER_RECENCY_HALF_LIFE_YEARS)
        : 0;
    const impact =
      (h._source?.citationCount ?? 0) > KEY_PAPER_IMPACT_MIN_CITATIONS ? KEY_PAPER_IMPACT_BOOST : 0;
    return KEY_PAPER_RELEVANCE_WEIGHT * rel + KEY_PAPER_RECENCY_WEIGHT * rec + impact;
  };
  return hits
    .map((h, i) => ({ h, i, s: blend(h) }))
    .sort(
      (a, b) =>
        b.s - a.s ||
        (b.h._source?.citationCount ?? 0) - (a.h._source?.citationCount ?? 0) ||
        a.i - b.i,
    )
    .map((x) => x.h);
}

export async function fetchKeyPaper(args: {
  cwid: string;
  /** The resolved concept's descendant UIs (the count's subtree); empty for a free-text-only query. */
  descriptorUis: string[];
  /** The literal query, for the `<mark>` highlight and the free-text fallback filter. */
  contentQuery: string;
  /** MATCHA_GLOSS_INWORDS — the sponsor gloss's DISTINCTIVE terms (`distinctiveGlossTerms`), so a
   *  paper that carries the sponsor's own phrasing gets it `<mark>`-highlighted alongside the
   *  concept. Highlight-only, like `conceptLabel` — it never changes which papers are admitted.
   *
   *  This is the whole point of scoping the "in their words" evidence HERE rather than on the
   *  person-level `publicationTitles` rollup: admission is already `wcmAuthorCwids = cwid` AND
   *  `meshDescriptorUi ∈ descriptorUis`, so a marked title is provably a paper of THIS scholar
   *  tagged under THIS concept. The rollup could only ever say "this word appears somewhere in this
   *  person's corpus", which measured ~50% off-concept fragments. */
  glossTerms?: string;
  /** #1351 — the resolved concept's display name (e.g. "Pharmacogenetics"). When
   *  set, titles that carry the concept term get `<mark>`-highlighted even if the
   *  literal query isn't in the title (the common tagged-match case). */
  conceptLabel?: string;
  /** #1366 follow-up — pmids already claimed by a sibling stacked line. Dropped at
   *  the QUERY level (`must_not`) so this line pulls its top-N from the NON-claimed
   *  pool, instead of fetching then post-filtering (which could empty the panel). */
  exclude?: string[];
  /** Two-concept pair — the SECONDARY concept's descendant UIs. Papers tagged under both
   *  concepts rank first (`KEY_PAPER_SECONDARY_BOOST`); admission is unchanged. */
  secondaryDescriptorUis?: string[];
}): Promise<RepresentativePub[]> {
  const cwid = args.cwid?.trim();
  const contentQuery = args.contentQuery?.trim() ?? "";
  const conceptLabel = args.conceptLabel?.trim() ?? "";
  const glossTerms = args.glossTerms?.trim() ?? "";
  const descriptorUis = args.descriptorUis ?? [];
  const exclude = args.exclude ?? [];
  const secondaryUis = descriptorUis.length > 0 ? (args.secondaryDescriptorUis ?? []) : [];
  if (!cwid) return [];
  // Need at least one way to identify a relevant pub: a resolved concept subtree
  // OR a literal query to scan. Neither ⇒ nothing to fetch.
  if (descriptorUis.length === 0 && contentQuery.length === 0) return [];

  // The match predicate: the concept subtree when resolved, else the literal scan.
  const matchFilter =
    descriptorUis.length > 0
      ? { terms: { meshDescriptorUi: descriptorUis } }
      : {
          multi_match: {
            query: contentQuery,
            fields: ["title", "abstract"],
            operator: "and" as const,
          },
        };

  // Cache key — the concept (stable across literal phrasing) when resolved, else
  // the literal query. Distinct namespace from the page-level reason-agg keys.
  const cacheKey = JSON.stringify([
    "key-paper",
    cwid,
    descriptorUis.length > 0 ? [...descriptorUis].sort() : `q:${contentQuery}`,
    // #1366 — the exclude set changes the result, so it MUST bucket the cache (two
    // lines with different claimed-pmid sets must not collide on the same key).
    exclude.length > 0 ? [...exclude].sort() : null,
    // MATCHA_GLOSS_INWORDS — the gloss changes the HIGHLIGHT (`titleHtml`), which is part of the
    // cached value, so it must bucket the cache too. Off-flag this is a trailing `null`: not the
    // literal pre-change key (the array gained an element), but the cache is a process-local Map
    // that starts empty every deploy, so the miss costs one cold fetch and nothing else.
    glossTerms.length > 0 ? `g:${glossTerms}` : null,
    // The pair reorders the result, so it buckets the cache too (trailing `null` when absent).
    secondaryUis.length > 0 ? [...secondaryUis].sort() : null,
  ]);

  // The admitted SET is the bool `filter` (author + concept/free-text) — UNCHANGED
  // from before, so recall is identical. The new `should` injects a keyword-
  // relevance BM25 `_score` (omitted when there is no literal query to score); it
  // carries NO `minimum_should_match`, so it affects ORDER only, never admission.
  const boolQuery = {
    bool: {
      filter: [{ term: { wcmAuthorCwids: cwid } }, matchFilter],
      // #1366 — exclude the sibling-claimed pmids from the candidate pool itself, so
      // the panel under-fills from the remaining pool rather than resolving empty.
      ...(exclude.length > 0 ? { must_not: [{ terms: { pmid: exclude } }] } : {}),
      ...(contentQuery.length > 0 || secondaryUis.length > 0
        ? {
            should: [
              ...(contentQuery.length > 0
                ? [
                    {
                      multi_match: {
                        query: contentQuery,
                        fields: ["title^2", "abstract"],
                        operator: "or" as const,
                      },
                    },
                  ]
                : []),
              ...(secondaryUis.length > 0
                ? [{ terms: { meshDescriptorUi: secondaryUis, boost: KEY_PAPER_SECONDARY_BOOST } }]
                : []),
            ],
          }
        : {}),
    },
  };

  return cachedReasonAgg<RepresentativePub[]>(cacheKey, async () => {
    const resp = await searchClient().search({
      index: PUBLICATIONS_INDEX,
      body: {
        // Pull a POOL of the most keyword-relevant candidates (the `year` tiebreak
        // fills the no-keyword tail with recent concept-tagged pubs), then re-rank
        // app-side by the 60/40 blend (`rankKeyPaperHitsByBlend`). `track_scores`
        // so the BM25 `_score` is returned for the blend even though we sort.
        size: KEY_PAPER_CANDIDATE_POOL,
        track_scores: true,
        _source: ["pmid", "title", "year", "citationCount", "journal", "wcmAuthors"],
        query: boolQuery,
        sort: [
          { _score: { order: "desc" } },
          { year: { order: "desc", missing: "_last" } },
        ],
        // #1351 — highlight the LITERAL query AND (when one resolved) the concept
        // term. So a descriptor-tagged title that carries the concept term verbatim
        // (e.g. "Pharmacogenetics …") now marks it, instead of rendering plain
        // because the literal typed query ("Pharmacogenomics") isn't present.
        // Highlight-only — admission/rank unchanged.
        // MATCHA_GLOSS_INWORDS adds a third clause: the gloss's distinctive terms, so the
        // sponsor's own phrasing is marked on a paper already proven to be this scholar's AND
        // under this concept's subtree. Title-only by decision (titles are the honest short
        // display unit); abstracts are not highlighted.
        ...(contentQuery.length > 0 || conceptLabel.length > 0 || glossTerms.length > 0
          ? {
              highlight: {
                fields: { title: { number_of_fragments: 0 } },
                highlight_query: {
                  bool: {
                    should: [
                      ...(contentQuery.length > 0
                        ? [{ multi_match: { query: contentQuery, fields: ["title"], operator: "or" } }]
                        : []),
                      ...(conceptLabel.length > 0
                        ? [{ match_phrase: { title: conceptLabel } }]
                        : []),
                      ...(glossTerms.length > 0
                        ? [{ multi_match: { query: glossTerms, fields: ["title"], operator: "or" } }]
                        : []),
                    ],
                  },
                },
                pre_tags: ["<mark>"],
                post_tags: ["</mark>"],
              },
            }
          : {}),
      } as object,
    });
    const hits = (resp.body as { hits?: { hits?: unknown[] } }).hits?.hits ?? [];
    // Re-rank the keyword-ranked pool by the owner's blend — 0.6·relevance +
    // 0.4·recency + a small >50-citation nudge — then shape the top 3 via the
    // shared parser (it preserves order).
    const ranked = rankKeyPaperHitsByBlend(hits as KeyPaperHit[], new Date().getUTCFullYear());
    // `cwid` — the person we fetched FOR. Their role on the paper, not the paper's roles.
    return parseReasonTopHits({ top: { hits: { hits: ranked as never } } }, 3, cwid);
  });
}

export type PublicationHit = {
  /**
   * OpenSearch BM25 `_score` for this hit (#1329). Query-scaled and NOT
   * cross-query comparable — consumers normalize per query (÷ the query's
   * max). Surfaced raw; result ordering is unchanged. Absent when OpenSearch
   * returned no score for the hit.
   */
  relevanceScore?: number;
  pmid: string;
  title: string;
  /**
   * The matched title with the query terms wrapped in `<mark>`, present only
   * when `SEARCH_PUB_HIGHLIGHT` is on and the title matched. The row renders this
   * (with the marks restyled) instead of the plain `title`; falls back to
   * `title` otherwise. The indexed title is plain text, so the fragment carries
   * no other markup.
   */
  titleHighlight: string | null;
  journal: string | null;
  year: number | null;
  publicationType: string | null;
  citationCount: number;
  doi: string | null;
  pmcid: string | null;
  pubmedUrl: string | null;
  /** Chip-ready WCM author list with first/senior flags + headshot endpoint,
   *  matching the topic page's TopicPublicationHit.authors shape. */
  wcmAuthors: Array<{
    name: string;
    cwid: string;
    /** Nullable: a soft-deleted doctoral-student co-author (#1026) may have no
     *  slug. A null slug forces a NON-LINKED chip — the FERPA-required rendering. */
    slug: string | null;
    identityImageEndpoint: string;
    isFirst: boolean;
    isLast: boolean;
    /** #536 — drives co-author chip link suppression for hidden roles. */
    roleCategory: string | null;
  }>;
  /**
   * Issue #259 §1.8 — doc-level MAX `impactScore` across this pub's
   * `publication_topic` rows (max over cwids and parent topics). Null when
   * the pub has no non-null impact rows, OR when the §1.8 flag is off
   * (in which case the field is suppressed at the API boundary). Renders
   * as `"Impact: 78"` on the row when `conceptImpactScore` is null.
   */
  impactScore: number | null;
  /**
   * Issue #259 §1.8 — MAX `impactScore` across the pub's topic rows whose
   * `parentTopicId` matches one of the resolved MeSH descriptor's anchored
   * curated topics (from `meshResolution.curatedTopicAnchors`, §1.4).
   * Null when no MeSH descriptor resolved, no anchors, no matching rows,
   * or all matching impact values are null. When non-null, the row renders
   * `"Concept impact: 78"` and the "Impact" fallback is suppressed.
   */
  conceptImpactScore: number | null;
  /**
   * Issue #316 PR-C follow-up — GPT-generated rubric justification for
   * `impactScore`. Sourced from `Publication.impactJustification` via
   * the OS `_source` payload (search-index ETL emits it). When present
   * alongside a non-null `impactScore`, the UI surfaces the text as a
   * hover/focus tooltip on the inline `Impact: NN` value. Null when the
   * pub has no LLM impact data or the impact flag is off (same gating as
   * `impactScore`).
   */
  impactJustification: string | null;
  /**
   * Issue #288 PR-A — whether `Publication.abstract` is non-empty on the OS
   * `_source` payload (the search-index ETL writes it on the per-pub doc; see
   * etl/search-index/index.ts). #1995 — the text itself is no longer shipped:
   * 20 abstracts were ~11% of the results-page flight payload, so the row
   * passes this to `PublicationMeta`'s `lazyAbstract` (#1537) and the text is
   * fetched from `/api/publications/[pmid]` on first open instead.
   */
  hasAbstract: boolean;
  /**
   * Issue #707 — the publications twin of `PeopleHit.matchProvenance` (#688).
   * Present only when `SEARCH_PUB_MATCH_PROVENANCE` is on, the topic query
   * resolved to a MeSH descriptor, AND this publication is tagged with the
   * descriptor (`concept`) or a narrower descendant (`narrower`) — the concept
   * match the title highlighter can't explain. Omitted otherwise. Rendered as
   * the same "Why this match" note the Scholars tab uses.
   */
  matchProvenance?: MatchProvenance;
  /**
   * Issue #718 — unstructured author byline shown when `wcmAuthors` is empty
   * because the pub's only confirmed WCM author was soft-deleted (left WCM), so
   * the row would otherwise render with no attribution at all. Suppression-safe:
   * null whenever the emptiness involves a suppressed author (ADR-005-dark or
   * `scholar.status='suppressed'`), so the byline can never surface a suppressed
   * scholar. Cleaned of `authors_string`'s `(( ))` WCM markers. Hydrated from
   * MySQL per page (no reindex) — see `fetchAuthorBylineForPmids`. Always null
   * when `wcmAuthors` is non-empty (chips win).
   */
  authorsFallback: string | null;
  /**
   * The paper's display-ready translational stage (the index doc's
   * `translationalStage`, already passed through `displayStage`). Absent when
   * the paper has no displayable stage or `SEARCH_PUBS_TRANSLATIONAL_STAGE_FACET`
   * is off, so the row shows nothing.
   */
  translationalStage?: TranslationalStage;
};

export type SearchFacetBucket = { value: string; count: number };

/** Research type bucket. `physician` / `other` are the nested child counts
 *  (`isPhysician` true / false), present only while
 *  `SEARCH_PEOPLE_RESEARCH_TYPE_NESTED` is on; both 0 before the reindex. */
export type ResearchTypeFacetBucket = SearchFacetBucket & { physician?: number; other?: number };

/** Issue #88 — Author facet bucket, hydrated server-side with display name +
 *  slug. #1410 — the avatar endpoint was dropped from the payload (it was
 *  ~95 bytes on each of up to 500 buckets, ~24% of the whole response) because
 *  it is a pure function of `cwid`; the client `HeadshotAvatar` derives it via
 *  `identityImageEndpoint(cwid)`. Byte-identical URL because `SCHOLARS_HEADSHOT_BASE`
 *  is unset in every env (⇒ same default server-side and client-side). */
export type WcmAuthorFacetBucket = {
  cwid: string;
  displayName: string;
  slug: string;
  count: number;
};

/** Dept/division facet bucket — keyed by the ETL-emitted composite key,
 * carries a pre-rendered display label (e.g. "Cardiology — Medicine"). */
export type DeptDivBucket = { value: string; label: string; count: number };

/**
 * Discriminator for which query shape `searchPeople` used for a given
 * request. Logged by the search route (issue #259 §1.1) so the analytics
 * stream can attribute result-count and ranking changes to the correct
 * code path. Reserved values (`concept_filtered`, `concept_fallback`) name
 * future §1.6 shapes up front to avoid a schema migration later.
 *
 * Issue #309 / SPEC §6.1.2 — `name_template` names the v3 name-shape body
 * (name fields only). Issue #310 / SPEC §6.1.3 — `topic_template` names the v3
 * topic-shape body (re-weighted cross_fields ladder wrapped in a
 * function_score). Issue #311 / SPEC §6.1.4 — `department_template` names the
 * v3 department-shape body (dept/title/name fields, no pub fields, no
 * function_score) and `hybrid_template` names the additive name⊕topic body
 * (name-template clauses + the topic boost ladder in a single bool, no
 * function_score). All four are independent of the #259 restructure flag: when
 * the relevance mode is `v3` and the classifier returns the matching shape,
 * these labels supersede `restructured_msm` so analytics can tell each v3 body
 * apart from the cross_fields fallback. SPEC §12 PR-5 (#312) retired the
 * `SEARCH_PEOPLE_QUERY_RESTRUCTURE` flag and its `legacy_multi_match`
 * (flat best_fields) body; `restructured_msm` is now the sole non-template
 * label (legacy rollback mode + unrouted shapes).
 */
export type PeopleQueryShape =
  | "restructured_msm"
  | "name_template"
  | "topic_template"
  | "department_template"
  | "hybrid_template"
  | "concept_filtered"
  | "concept_fallback";

export type PeopleSearchResult = {
  hits: PeopleHit[];
  total: number;
  page: number;
  pageSize: number;
  /** Which query shape served this request — telemetry-only (issue #259). */
  queryShape: PeopleQueryShape;
  /**
   * Issue #310 / SPEC §9 — did the §6.1.3 attribution boost move any result?
   * `true` / `false` when the v3 topic template ran against a resolved
   * descriptor; `null` when the boost wasn't in play (non-topic shape, legacy
   * mode, or no MeSH resolution). Per-request, not per-result.
   */
  attributionBoostFired: boolean | null;
  /**
   * #2215 — `true` when the primary search returned nothing and these results
   * come from the typo-tolerant fuzzy retry (`SEARCH_TYPO_FALLBACK`). Absent on
   * every other response (flag off, or the primary search found results).
   */
  typoFallback?: boolean;
  facets: {
    deptDivs: DeptDivBucket[];
    personTypes: SearchFacetBucket[];
    activity: { hasGrants: number; recentPub: number };
    /** Issue #233 — bucket counts for the PI facet. `multi` reflects the
     *  current `piMin`. `none` is the baseline (all results matching the
     *  other filters; used as the count beside the "No filter" radio). */
    pi: { none: number; any: number; active: number; multi: number };
    /**
     * #2300 — `isClinical` checkbox facet bucket counts, excluding-self
     * (`filtersExcept("isClinical")`), same pattern as `activity`. Both
     * `true` and `false` are reported so a caller can label either state.
     * `{ true: 0, false: 0 }` while `SEARCH_PEOPLE_CLINICAL_RANK_FACETS` is
     * off (or pre-reindex) — never omitted, so a consumer never has to
     * special-case an absent key.
     */
    isClinical: { true: number; false: number };
    /**
     * #2300 — `professorialRank` multi-select facet buckets, same shape as
     * `personTypes` (excluding-self counts). Empty while
     * `SEARCH_PEOPLE_CLINICAL_RANK_FACETS` is off (or pre-reindex).
     */
    professorialRank: SearchFacetBucket[];
    /**
     * #2306 — "Early Stage Investigator" checkbox facet bucket counts, same
     * shape as `isClinical`. `{ true: 0, false: 0 }` while
     * `SEARCH_PEOPLE_ESI_FACET` is off (or pre-reindex).
     */
    earlyStageInvestigator: { true: number; false: number };
    /**
     * Institution facet — `primaryOrgCode` multi-select buckets (bare ED codes;
     * the page resolves labels via `institutionDisplayName`), same shape as
     * `professorialRank`. Empty while `SEARCH_PEOPLE_INSTITUTION_FACET` is off
     * (or pre-reindex) — never omitted.
     */
    institutions: SearchFacetBucket[];
    /** Research type facet buckets ("lab" / "clinical"). Empty while
     *  `SEARCH_PEOPLE_RESEARCH_TYPE_FACET` is off (or pre-reindex). */
    researchTypes: ResearchTypeFacetBucket[];
  };
};

/**
 * Discriminator for which query shape `searchPublications` used. Mirrors
 * `PeopleQueryShape` so downstream analytics can group by `type +
 * queryShape`. Reserved values name the §1.6 concept-filter shapes up
 * front to avoid a schema migration when they ship.
 */
export type PublicationsQueryShape =
  | "legacy_multi_match"
  | "restructured_msm"
  | "concept_filtered"
  | "concept_fallback"
  | "concept_expanded";

export type PublicationsSearchResult = {
  hits: PublicationHit[];
  total: number;
  page: number;
  pageSize: number;
  /** Which query shape served this request — telemetry-only (issue #259). */
  queryShape: PublicationsQueryShape;
  /**
   * Issue #259 SPEC §7.5 — telemetry fields surfaced for the route-handler
   * log line. Populated unconditionally so the per-request log schema is
   * stable across modes; `null` distinguishes "no resolution" from
   * "resolution with N anchors" (N >= 0). PR 2 populates `descendantUis`
   * on every resolution regardless of consumption, so under `strict` /
   * `off` modes the field carries the *would-be* set size — the baseline
   * distribution for §7.3 pre-flip latency/recall comparison.
   */
  meshDescendantSetSize: number | null;
  meshAnchorCount: number | null;
  /**
   * Issue #645 — recency tilt applied to this request (telemetry). The resolved
   * `SEARCH_PUB_RELEVANCE_RECENCY` mode; `recencyOriginYear` is the gauss origin
   * actually used, or `null` when the tilt was NOT applied (mode `off`, or an
   * explicit non-relevance sort). Surfaced so the route log can attribute a
   * ranking shift to the tilt and confirm the origin year (clock-seam guard).
   */
  recencyMode: PubRecencyMode;
  recencyOriginYear: number | null;
  /**
   * #2215 — `true` when the primary search returned nothing and these results
   * come from the typo-tolerant fuzzy retry (`SEARCH_TYPO_FALLBACK`). Absent on
   * every other response.
   */
  typoFallback?: boolean;
  facets: {
    publicationTypes: SearchFacetBucket[];
    journals: SearchFacetBucket[];
    wcmAuthorRoles: { first: number; senior: number; middle: number };
    /** Issue #88 — top WCM authors in the current result set, hydrated. */
    wcmAuthors: WcmAuthorFacetBucket[];
    /** Total distinct WCM authors across the current result set (header
     *  count). May be larger than `wcmAuthors.length` when the agg cap is
     *  hit; surface the true cardinality so the rail can render `Author 1,619`. */
    wcmAuthorsTotal: number;
    /** Issue #183 — contextual count per Mentoring activity bucket. Each
     *  value is the number of publications that would be returned if the
     *  user ticked just that checkbox, holding all other filters constant
     *  (i.e. matches the filtersExcept pattern used by the other facets). */
    mentoringPrograms: Record<MentoringProgramKey, number>;
    /** Issue #837 — Department facet buckets (WCM-author department key →
     *  count) in the current result set, computed excluding the department
     *  axis itself (the `filtersExcept` pattern). Empty when
     *  `SEARCH_PUB_DEPARTMENT_FILTER` is off. The /search page resolves each
     *  `value` key to a display label via `resolveDeptDivLabels()`. */
    departments: SearchFacetBucket[];
    /** Institution facet — `wcmAuthorInstitutions` buckets (bare ED codes; the
     *  page labels them via `institutionDisplayName`). Empty while
     *  `SEARCH_PUB_INSTITUTION_FACET` is off (or pre-reindex) — never omitted. */
    institutions: SearchFacetBucket[];
    /** Translational stage facet — `translationalStage` buckets in the fixed
     *  T0 → T3-4 order, non-zero counts only, computed excluding the axis
     *  itself. Empty while `SEARCH_PUBS_TRANSLATIONAL_STAGE_FACET` is off (or
     *  pre-reindex) — never omitted. */
    translationalStages: SearchFacetBucket[];
  };
};

/**
 * #1973 — bucket cap shared by both `cwids` terms aggs below.
 *
 * Both aggs collect WCM scholar cwids, so their bucket count cannot exceed the number of
 * scholars in the corpus — ~8,742 as of 2026-07-26, and a slow-growing figure. The old
 * 5,000 sat BELOW that ceiling, which made truncation reachable by construction, and it
 * was measured firing on deployed staging the day #1971 made it observable: `patients`
 * dropped 132 docs and `study` dropped 358. Because a terms agg keeps the
 * HIGHEST-doc_count buckets, the dropped cwids are the lowest-count ones — precisely the
 * scholars whose single matching paper is their only evidence.
 *
 * Set above the corpus ceiling with room to grow, so truncation stops being a live
 * failure mode rather than something we monitor. `cwidBucketsOrWarn` still reports it,
 * which now means "the corpus outgrew this constant" instead of "a broad query ran".
 * ponytail: one constant, not agg pagination — the ceiling is bounded and small, so
 * composite-agg paging would be machinery for a problem this removes outright.
 */
const CWID_AGG_CAP = 25_000;

/**
 * #921 — concept-scope grant axis. The People index carries no grant MeSH, so
 * to include scholars FUNDED on a concept (not only those who PUBLISHED on it)
 * we ask the Funding index which WCM investigators hold a grant whose concept
 * gate field (`SEARCH_FUNDING_MESH_GATE` via {@link resolveFundingMeshGateField})
 * intersects the resolved descendant set, then union those cwids into the People
 * query. Size-capped: a concept broader than the cap undercounts the union,
 * acceptable for a dark count-oriented feature (no silent ranking change).
 */
const GRANT_AXIS_CWID_CAP = CWID_AGG_CAP;

/**
 * Read a size-capped `cwids` terms agg, warning when OpenSearch actually TRUNCATED it.
 *
 * Both callers below cap the agg at 5000 to bound the response, and a terms agg keeps
 * the HIGHEST-doc_count buckets — so a query broader than the cap silently drops the
 * lowest-count cwids: exactly the tail scholars whose single matching paper or grant is
 * their only evidence. Measured 2026-07-26 against deployed staging (`exact` scope): the
 * broadest single-word queries reach 3,841 matching scholars over an 8,742-scholar
 * corpus, so the cap sits well inside the reachable range. The prior "largest observed
 * was 36" was a narrow-query sampling artifact, not a headroom measurement.
 *
 * `sum_other_doc_count` is OpenSearch's own exact truncation signal (0 ⇒ nothing was
 * dropped), so this cannot false-positive the way a `buckets.length === cap` test can.
 * ponytail: log-only — it makes the truncation observable. Raise the cap or paginate the
 * agg only if this actually fires.
 */
function cwidBucketsOrWarn(
  body: unknown,
  o: { event: string; index: string; cap: number },
): string[] {
  const agg = (
    body as {
      aggregations?: {
        cwids?: { buckets?: Array<{ key: string }>; sum_other_doc_count?: number };
      };
    }
  ).aggregations?.cwids;
  const droppedDocs = agg?.sum_other_doc_count ?? 0;
  if (droppedDocs > 0) console.warn(JSON.stringify({ ...o, droppedDocs }));
  return (agg?.buckets ?? []).map((b) => b.key);
}

async function collectGrantMatchedCwids(descendantUis: string[]): Promise<string[]> {
  if (descendantUis.length === 0) return [];
  const meshGateField = resolveFundingMeshGateField();
  const resp = await searchClient().search({
    index: FUNDING_INDEX,
    body: {
      size: 0,
      query: { bool: { filter: [{ terms: { [meshGateField]: descendantUis } }] } },
      aggs: {
        cwids: { terms: { field: "wcmInvestigatorCwids", size: GRANT_AXIS_CWID_CAP } },
      },
    } as object,
  });
  return cwidBucketsOrWarn(resp.body, {
    event: "grant_axis_cwid_cap_hit",
    index: FUNDING_INDEX,
    cap: GRANT_AXIS_CWID_CAP,
  });
}

/**
 * #1951 — `Exact word` scope. The control presented as a precision lever but
 * returned the identical set as the default: it only ever downgraded evidence
 * labels, because `exact` merely withholds the resolved descriptor (no concept
 * expansion) and the topic must-clause still admits on `publicationMesh`
 * (concept LABELS, not the scholar's words) and on identity fields.
 *
 * "Exact word" now means what it says: the query's words literally appear in the
 * scholar's own work. Three sources, per the owner's call — a publication, a
 * grant, or the clinical profile. Publications and grants live in their own
 * indexes, so each needs one capped `size:0` cwid lookup; the clinical profile is
 * on the people doc and rides the main query with no extra hop.
 *
 * `operator: "and"` on both: every query word must be present. Same
 * size-capped-agg shape as {@link collectGrantMatchedCwids} (#921); a query
 * broader than the cap undercuts the union rather than silently reordering.
 * Both run ONLY under `exact` scope, so every other scope is byte-identical.
 */
const EXACT_WORD_CWID_CAP = CWID_AGG_CAP;

async function collectCwidsByLiteralText(
  index: string,
  cwidField: string,
  fields: string[],
  query: string,
): Promise<string[]> {
  if (query.trim().length === 0) return [];
  const resp = await searchClient().search({
    index,
    body: {
      size: 0,
      query: {
        bool: {
          must: [
            {
              multi_match: {
                query,
                fields,
                type: "cross_fields",
                operator: "and",
              },
            },
          ],
        },
      },
      aggs: { cwids: { terms: { field: cwidField, size: EXACT_WORD_CWID_CAP } } },
    } as object,
  });
  return cwidBucketsOrWarn(resp.body, {
    event: "exact_word_cwid_cap_hit",
    index,
    cap: EXACT_WORD_CWID_CAP,
  });
}

/**
 * Per-pmid BM25 relevance for a compiled grant query (`[{ q, w }]` weighted terms),
 * normalized to [0,1] by ÷ this query's own max — OS `_score` is NOT cross-query
 * comparable, so the normalization is encapsulated here and callers only ever see the
 * scaled value. ONE OpenSearch round-trip (no aggs, `_source:["pmid"]`); an
 * empty/absent query yields an empty map so the relevance boost simply no-ops.
 * Used by the subtopic-grain reverse matcher (grant→researcher).
 */
export async function relevanceScoresForQuery(
  matchQuery: unknown,
  size = 1000,
): Promise<Map<string, number>> {
  const terms = (Array.isArray(matchQuery) ? matchQuery : []).filter(
    (t): t is { q: string; w?: number } =>
      !!t &&
      typeof t === "object" &&
      typeof (t as { q?: unknown }).q === "string" &&
      (t as { q: string }).q.trim() !== "",
  );
  if (terms.length === 0) return new Map();

  const should = terms.map((t) => ({
    multi_match: {
      query: t.q,
      fields: ["title^2", "abstract"],
      boost: typeof t.w === "number" && t.w > 0 ? t.w : 1,
    },
  }));
  const resp = await searchClient().search({
    index: PUBLICATIONS_INDEX,
    body: { size, _source: ["pmid"], track_total_hits: false, query: { bool: { should } } } as object,
  });
  const hits =
    (resp.body as unknown as { hits?: { hits?: Array<{ _score?: number; _source?: { pmid?: string } }> } })
      .hits?.hits ?? [];

  let max = 0;
  const raw: Array<[string, number]> = [];
  for (const h of hits) {
    const pmid = h._source?.pmid;
    const s = h._score ?? 0;
    if (typeof pmid === "string" && s > 0) {
      raw.push([pmid, s]);
      if (s > max) max = s;
    }
  }
  if (max <= 0) return new Map();
  return new Map(raw.map(([pmid, s]) => [pmid, s / max]));
}

/**
 * #1343 — concept-axis on-topic CONCENTRATION. Ranks WCM authors of the resolved
 * concept (descendant descriptor set) by how *concentrated* their work is on it,
 * not by raw on-topic volume, then returns `{ cwid, total }` — the SAME shape
 * `getAreaScholarConcentration` returns, so it feeds `buildAreaBoostFunctions`
 * and the prominence slot UNCHANGED (`total` is a tiering score, never surfaced).
 * Reaches MeSH-concept queries with no curated Research Area (the area rollup
 * only covers curated areas).
 *
 * Why concentration, not count: ranking by raw on-topic `doc_count` rewarded
 * high-VOLUME authors who merely had many on-topic pubs (a ~900-pub cardiologist
 * with 20 obesity pubs out-tiered a 30-pub obesity specialist) — the exact volume
 * dominance the boost was meant to fix (staging A/B 2026-06-29). Score is
 * {@link concentrationScore} = `n · share^alpha` (on-topic count × on-topic
 * fraction, raised to a tunable exponent — ADR-011 B1): rewards BOTH real
 * output and focus, so a niche specialist out-tiers an incidental generalist
 * while a genuine high-output expert (high n AND high fraction) still leads.
 * `alpha = 1` (code default) is byte-identical to the originally-shipped
 * `n²/total`; `alpha = 0` collapses to pure count. Pure fraction would
 * over-reward 1–2-pub authors; the n numerator + the `CONCEPT_CONCENTRATION_MIN_PUBS`
 * floor prevent that at any alpha.
 *
 * Sources the publications index (`meshDescriptorUi` ∩ `wcmAuthorCwids`, both
 * already indexed — NO reindex): one agg for on-topic counts, a second for each
 * author's total pub count (the fraction denominator). Both cached together under
 * one key, capped at `limit`, so a broad concept can't saturate the search pool.
 * `doc_count` IS the distinct pmid count (one doc per pmid).
 * ponytail: n²/total over two aggs; a reindexed per-scholar on-topic-fraction
 *   field would drop the 2nd round-trip if this proves out (spec OQ-7).
 */
export async function getConceptScholarConcentration(
  descendantUis: string[],
  limit: number,
  /**
   * Two-concept queries (`SEARCH_MESH_SECONDARY_CONCEPT`): when given, the on-topic
   * count is publications tagged in THIS subtree AND `descendantUis` — true
   * co-occurrence, one extra `terms` filter on the same agg. The denominator
   * (author total) and the concentration formula are unchanged, so a scholar
   * is tiered by how much of their output sits at the intersection.
   */
  secondaryDescendantUis: string[] = [],
): Promise<{ cwid: string; total: number }[]> {
  if (descendantUis.length === 0 || limit <= 0) return [];
  // ADR-011 B1 — resolved OUTSIDE the cached closure and folded into the cache
  // key: alpha is a `?flags=`-swept A/B lever (SEARCH_PEOPLE_CONCEPT_ALPHA),
  // so two requests for the same descendant set at different alpha values
  // must not collide on one cached score list.
  const alpha = resolveConceptConcentrationAlpha();
  const onTopicFilter = [
    { terms: { meshDescriptorUi: descendantUis } },
    ...(secondaryDescendantUis.length > 0
      ? [{ terms: { meshDescriptorUi: secondaryDescendantUis } }]
      : []),
  ];
  const secondaryKey =
    secondaryDescendantUis.length > 0 ? `+${[...secondaryDescendantUis].sort().join(",")}` : "";
  return cachedReasonAgg<{ cwid: string; total: number }[]>(
    `concept-concentration:${[...descendantUis].sort().join(",")}${secondaryKey}:${limit}:${alpha}`,
    async () => {
      const authorBuckets = (resp: unknown): { key: string; doc_count: number }[] =>
        (
          resp as {
            body?: {
              aggregations?: { byAuthor?: { buckets?: { key: string; doc_count: number }[] } };
            };
          }
        ).body?.aggregations?.byAuthor?.buckets ?? [];
      // 1. On-topic pub count per WCM author.
      const onTopicResp = await searchClient().search({
        index: PUBLICATIONS_INDEX,
        body: {
          size: 0,
          query: { bool: { filter: onTopicFilter } },
          aggs: { byAuthor: { terms: { field: "wcmAuthorCwids", size: limit } } },
        } as object,
      });
      const onTopic = authorBuckets(onTopicResp)
        .map((b) => ({ cwid: b.key, n: b.doc_count }))
        .filter((a) => a.n >= CONCEPT_CONCENTRATION_MIN_PUBS);
      if (onTopic.length === 0) return [];
      // 2. Each author's TOTAL WCM-authored pub count (the fraction denominator).
      //    `include` pins the buckets to exactly our authors so co-authors can't
      //    crowd them out; each doc_count is then that author's whole-index total
      //    (every doc an author is on matches the cwid filter, so it's counted).
      const cwids = onTopic.map((a) => a.cwid);
      const totalResp = await searchClient().search({
        index: PUBLICATIONS_INDEX,
        body: {
          size: 0,
          query: { bool: { filter: [{ terms: { wcmAuthorCwids: cwids } }] } },
          aggs: {
            byAuthor: { terms: { field: "wcmAuthorCwids", size: cwids.length, include: cwids } },
          },
        } as object,
      });
      const totalByCwid = new Map(
        authorBuckets(totalResp).map((b) => [b.key, b.doc_count] as [string, number]),
      );
      // 3. Concentration score n · share^alpha (ADR-011 B1 — generalises the
      //    shipped n²/total; alpha=1 is byte-identical to it). Tiered by
      //    buildAreaBoostFunctions' frac-of-max — that logic is UNCHANGED.
      return onTopic
        .map(({ cwid, n }) => ({
          cwid,
          total: concentrationScore(n, totalByCwid.get(cwid) ?? n, alpha),
        }))
        .sort((a, b) => b.total - a.total)
        .slice(0, limit);
    },
  );
}

/**
 * People search. A thin wrapper over {@link searchPeopleCore} that adds the #2215
 * typo-tolerant zero-result fallback when the caller opts in with
 * `typoFallback: true` (the /search route + SSR page pass
 * `resolveSearchTypoFallback()`; every other caller — e.g. the Matcha spine —
 * omits it and gets exactly the core search). The fallback fires only when the
 * primary search returns `total === 0`, so a non-empty search is the core result
 * object itself, byte-identical with the flag on or off.
 *
 * Not attempted for a CWID-shaped query or when a MeSH concept is in play (the
 * concept path has its own zero-result handling). The retry drops the shape
 * template (`shape: undefined`) and replaces the text clause with the fuzzy one
 * (`typoFuzzy`); every filter, facet axis, and the count-only mode carry over,
 * so a badge count and the list it labels fall back together.
 */
export async function searchPeople(opts: SearchPeopleOpts): Promise<PeopleSearchResult> {
  return withTypoFallback({
    enabled:
      !!opts.typoFallback && opts.shape !== "cwid" && (opts.meshDescendantUis?.length ?? 0) === 0,
    q: opts.q,
    corpus: "people",
    primary: () => searchPeopleCore(opts),
    fuzzy: () =>
      searchPeopleCore({
        ...opts,
        shape: undefined,
        genericDemote: false,
        typoFuzzy: opts.typoFallback || "on",
      }),
  });
}

export type SearchPeopleOpts = Omit<SearchPeopleCoreOpts, "typoFuzzy">;

/** The publication counts behind each card's "N of M publications" lines. */
async function loadReasonCounts(plan: PeopleSearchPlan, hits: RawPeopleHit[]) {
  const {
    opts,
    contentQuery,
    matchExplain,
    representativePub,
    resolvedConceptUi,
    reasonFromDoc,
    applyTopicTemplate,
    applyHybridTemplate,
    meshDescendantUis,
    queryShape,
  } = plan;
  // PLAN R4 — per-scholar "why this match" reason. When a concept resolved, ONE
  // aggregation on the publications index gives, per page cwid, the distinct
  // pmid count of the scholar's pubs tagged with the resolved descriptor set
  // (`tagged`) and matching the literal query in title/abstract (`mention`),
  // both exact via `cardinality` — distinct by construction, so neither can
  // exceed the scholar's total. No reindex. Skipped on the count-only badge path
  // and under `exact` scope (empty `meshDescendantUis`).
  // `taggedLatest` / `mentionLatest` (#2094 instrumentation) — the MOST RECENT
  // publication year among exactly the pubs each count counted, from a `max` sub-agg
  // that rides the SAME aggregation (no extra round-trip). OPTIONAL on purpose:
  // absent means UNKNOWN (the agg branch didn't run for that count, or no matching
  // pub carries a `year`), never 0 and never "this year". Payload only — nothing
  // reads it for ranking.
  const reasonCounts = new Map<string, ReasonCounts>();
  // Issue #967 / rep-papers disclosure — representative pubs per cwid, keyed by
  // which reason branch they belong to (tagged vs mention), up to 3 each.
  // Populated only under `representativePub`; empty otherwise.
  const reasonReps = new Map<
    string,
    { tagged?: RepresentativePub[]; mention?: RepresentativePub[] }
  >();
  const pageCwids = hits.map((h) => h._source.cwid);
  // Rep-papers disclosure (#1) — the reason aggregation also runs for a
  // content-shaped free-text query that did NOT resolve to a concept (e.g.
  // `16s rna`), so the card can show `N of M publications mention "<query>"` with
  // representative papers. `contentShape` is the set of bodies that search pub
  // content (topic / hybrid / the non-template restructured_msm) — NOT a name or
  // a department query, which carry no pub-mention evidence. When there is no
  // resolved descriptor (`meshDescendantUis` empty) the `tagged` sub-agg is
  // OMITTED below, so only `mention` is computed.
  const contentShape =
    applyTopicTemplate || applyHybridTemplate || queryShape === "restructured_msm";
  const runReasonAgg = contentShape;
  // The shared eligibility predicate for BOTH the doc-sourced and the
  // publications-index reason paths. (B's `skipReasonAgg` defers the reason line
  // entirely on the fast first paint, regardless of which source feeds it.)
  const reasonAggEligible =
    matchExplain &&
    contentQuery.length > 0 &&
    pageCwids.length > 0 &&
    runReasonAgg &&
    opts.skipReasonAgg !== true;
  // Search reason-from-doc — serve the tagged count from `_source.meshSubtreeCounts`
  // (O(1) lookup) and SKIP the publications-index tagged agg entirely. The
  // mention-only agg fires ONLY when the tagged count is zero for some page cwid
  // AND a free-text mention is possible — so a pure concept search issues NO
  // publications-index query at all on the initial render.
  if (reasonFromDoc && reasonAggEligible) {
    // #2094 — NO `taggedLatest` ON THIS BRANCH, AND IT CANNOT BE ADDED HERE.
    // `meshSubtreeCounts` is a precomputed per-subtree COUNT map; it carries no
    // years, so a doc-sourced tagged count has no year to report. Absence here
    // means UNKNOWN, never "no recent work".
    // Consequence, because the two callers differ: the SSR /search page passes
    // `reasonFromDoc: resolvePeopleReasonFromDoc()` (on in both deployed envs) and
    // so renders tagged lines with no year, while /api/search omits the option
    // entirely and takes the legacy agg below, which DOES carry `taggedLatest`.
    // Relevance panels read the API, so they get years; do not conclude from the
    // rendered page that years are missing. Closing the gap means indexing years
    // into `meshSubtreeCounts` — a reindex, deliberately out of scope here.
    // 1) Doc-sourced tagged counts. Capped at pubCount in `buildHitEvidenceInput`.
    for (const h of hits) {
      const taggedSecondary = opts.meshSecondary
        ? taggedCountFromDoc(h._source.meshSubtreeCounts, opts.meshSecondary.descriptorUi)
        : 0;
      reasonCounts.set(h._source.cwid, {
        tagged: taggedCountFromDoc(h._source.meshSubtreeCounts, resolvedConceptUi),
        mention: 0,
        ...(taggedSecondary > 0 ? { taggedSecondary } : {}),
      });
    }
    // 2) Mention-only fallback. The literal-query title/abstract scan can't be
    //    precomputed (unbounded input), but it's the cheap symmetric scan and is
    //    only worth running for cwids whose tagged count is 0 (the tagged branch
    //    already wins otherwise — the evidence ladder prefers tagged). A mention
    //    is "possible" only for a content-shaped query whose literal differs from
    //    the resolved concept; reuse the same `contentShape` gate. NO tagged
    //    filter, NO top_hits (key papers come lazily, §5).
    const zeroTaggedCwids = pageCwids.filter(
      (cwid) => (reasonCounts.get(cwid)?.tagged ?? 0) === 0,
    );
    if (contentShape && zeroTaggedCwids.length > 0) {
      type MentionBucket = {
        key: string;
        mention?: { doc_count?: number; maxYear?: { value?: number | null } };
      };
      const buckets = await cachedReasonAgg<MentionBucket[]>(
        // Distinct cache key from the legacy agg: mention-only, the zero-tagged
        // subset, no descendant set, no rep-pub. So a doc-sourced search never
        // shares a cache entry with the publications-index agg path.
        reasonAggKey({
          pageCwids: zeroTaggedCwids,
          meshDescendantUis: [],
          contentQuery,
          representativePub: false,
        }),
        async () => {
          const aggResp = await searchClient().search({
            index: PUBLICATIONS_INDEX,
            body: {
              size: 0,
              query: { bool: { filter: [{ terms: { wcmAuthorCwids: zeroTaggedCwids } }] } },
              aggs: {
                byAuthor: {
                  terms: {
                    field: "wcmAuthorCwids",
                    include: zeroTaggedCwids,
                    size: zeroTaggedCwids.length,
                  },
                  aggs: {
                    mention: {
                      filter: {
                        multi_match: {
                          query: contentQuery,
                          fields: ["title", "abstract"],
                          operator: "and",
                        },
                      },
                      // #2094 — most recent year among the mentioning pubs, on the
                      // agg that already runs. `year` is an indexed integer, so this
                      // is a doc-values scan over the already-filtered set.
                      aggs: { maxYear: { max: { field: "year" } } },
                    },
                  },
                },
              },
            } as object,
          });
          return (
            aggResp.body as {
              aggregations?: { byAuthor?: { buckets?: MentionBucket[] } };
            }
          ).aggregations?.byAuthor?.buckets ?? [];
        },
      );
      for (const b of buckets) {
        const cur = reasonCounts.get(b.key) ?? { tagged: 0, mention: 0 };
        const mentionLatest = b.mention?.maxYear?.value;
        reasonCounts.set(b.key, {
          tagged: cur.tagged,
          mention: b.mention?.doc_count ?? 0,
          // Omitted, not defaulted, when the sub-agg matched nothing (`value: null`)
          // or the response predates it — absent reads as UNKNOWN downstream.
          ...(mentionLatest != null ? { mentionLatest } : {}),
        });
      }
    }
  } else if (reasonAggEligible) {
    // Issue #967 — fetch the strongest representative pub within a reason filter:
    // most recent, then most cited. Highlight is keyed to the LITERAL query (not
    // the filter), so the title shows the matched term when it appears; a
    // descriptor-tagged title with no literal term highlights nothing and the
    // card renders plain text. Added to each filter only when the flag is on, so
    // the flag-off agg body is byte-identical to the pre-#967 shape.
    const repPubTopHits = {
      top_hits: {
        size: 3,
        sort: [
          { year: { order: "desc", missing: "_last" } },
          { citationCount: { order: "desc", missing: "_last" } },
        ],
        _source: ["pmid", "title", "year"],
        highlight: {
          fields: { title: { number_of_fragments: 0 } },
          highlight_query: {
            multi_match: { query: contentQuery, fields: ["title"], operator: "or" },
          },
          pre_tags: ["<mark>"],
          post_tags: ["</mark>"],
        },
      },
    };
    // C — reason-agg result cache. This aggregation is a pure function of
    // `[pageCwids, meshDescendantUis, contentQuery, representativePub]`, so
    // identical concurrent/repeat requests (pagination re-renders, the same
    // broad concept searched by several users) recompute the same buckets. The
    // module-level TTL + stale-while-revalidate + inflight-dedup (mirroring
    // home.ts) collapses N concurrent misses for the same key to ONE OpenSearch
    // round-trip, shedding the load that saturates the search thread pool. The
    // CACHED unit is the parsed `buckets` array, not the raw response.
    // #2094 — the `maxYear` sub-agg below is NOT part of `reasonAggKey`, which keys
    // only on the inputs. Harmless today (the cache is in-process, so a deploy starts
    // it empty); a PERSISTENT cache layer would have to add the agg shape to the key.
    type ReasonYearAgg = { maxYear?: { value?: number | null } };
    type ReasonAggBucket = {
      key: string;
      tagged?: { doc_count?: number } & ReasonTopHitsAgg & ReasonYearAgg;
      mention?: { doc_count?: number } & ReasonTopHitsAgg & ReasonYearAgg;
    };
    const buckets = await cachedReasonAgg<ReasonAggBucket[]>(
      reasonAggKey({ pageCwids, meshDescendantUis, contentQuery, representativePub }),
      async () => {
        const aggResp = await searchClient().search({
          index: PUBLICATIONS_INDEX,
          body: {
            size: 0,
            query: { bool: { filter: [{ terms: { wcmAuthorCwids: pageCwids } }] } },
            aggs: {
              byAuthor: {
                terms: { field: "wcmAuthorCwids", include: pageCwids, size: pageCwids.length },
                aggs: {
                  // The `tagged` sub-agg needs a resolved descriptor set; OMIT it
                  // when the query resolved to no concept (`meshDescendantUis`
                  // empty — the free-text mention path), so `tagged` stays
                  // 0/absent and only `mention` is computed.
                  ...(meshDescendantUis.length > 0
                    ? {
                        tagged: {
                          // A — the filter agg's intrinsic `doc_count` already IS
                          // the distinct-pmid count: the publications index is one
                          // doc per pmid (`_id = pmid`, etl/search-index/index.ts),
                          // so a `cardinality(pmid)` sub-agg is redundant CPU. Read
                          // `doc_count` directly below.
                          filter: { terms: { meshDescriptorUi: meshDescendantUis } },
                          aggs: {
                            // #2094 — most recent year among the TAGGED pubs. Rides
                            // this aggregation; adds no round-trip. Unconditional
                            // (unlike `top`), so the request body is no longer
                            // byte-identical to the pre-#2094 shape — a doc-values
                            // max over an already-filtered set, not a fetch.
                            maxYear: { max: { field: "year" } },
                            ...(representativePub ? { top: repPubTopHits } : {}),
                          },
                        },
                      }
                    : {}),
                  mention: {
                    filter: {
                      multi_match: {
                        query: contentQuery,
                        fields: ["title", "abstract"],
                        operator: "and",
                      },
                    },
                    // A — see `tagged` above: `doc_count` == distinct-pmid count
                    // for a one-doc-per-pmid index, so the cardinality sub-agg is
                    // dropped.
                    aggs: {
                      // #2094 — see `tagged` above.
                      maxYear: { max: { field: "year" } },
                      ...(representativePub ? { top: repPubTopHits } : {}),
                    },
                  },
                },
              },
            },
          } as object,
        });
        return (
          aggResp.body as {
            aggregations?: { byAuthor?: { buckets?: ReasonAggBucket[] } };
          }
        ).aggregations?.byAuthor?.buckets ?? [];
      },
    );
    for (const b of buckets) {
      const taggedLatest = b.tagged?.maxYear?.value;
      const mentionLatest = b.mention?.maxYear?.value;
      reasonCounts.set(b.key, {
        tagged: b.tagged?.doc_count ?? 0,
        mention: b.mention?.doc_count ?? 0,
        // Omitted, not defaulted — `value` is null when the filter matched nothing
        // (or no matching pub carries a `year`), and an absent year must read as
        // UNKNOWN rather than as 0 or as the current year.
        ...(taggedLatest != null ? { taggedLatest } : {}),
        ...(mentionLatest != null ? { mentionLatest } : {}),
      });
      if (representativePub) {
        reasonReps.set(b.key, {
          tagged: parseReasonTopHits(b.tagged),
          mention: parseReasonTopHits(b.mention),
        });
      }
    }
  }
  return { reasonCounts, reasonReps };
}

/** The method, tool and research-area facts behind each card's other evidence lines. */
async function loadMatchAwareEvidence(plan: PeopleSearchPlan, pageCwids: string[]) {
  const { contentQuery, matchAwareContext } = plan;
  // #824 follow-up — match-aware snippet derivation. All query-time; no reindex.
  //   methodReasonByCwid — per-scholar method-family reason ({ kind:"method" }).
  //     ONE batched `scholar_family` query over the page cwids for the resolved
  //     `(supercategory, familyLabel)`, overlay-gated so a #800-suppressed /
  //     #801-sensitive family NEVER surfaces (same invariant as the index emit).
  //   matchedTopicSlugs / topicLabelByMatchedSlug — drive { kind:"topic" }.
  //   topicLabelBySlug — slug→`Topic.label` map for the humanized-areas fallback.
  // Guarded by `matchAwareContext` (absent for headless callers), so those run
  // none of this and add no query.
  const methodReasonByCwid = new Map<string, { family: string; rawTools: unknown }>();
  //   methodPubCountByCwid — the method-INDEXED pub count that a method reason line
  //     is measured against (see `methodIndexedPubCounts`). Populated only when a
  //     method family actually resolved AND at least one scholar on the page is in
  //     it, so the off path and every non-method query add zero queries.
  const methodPubCountByCwid = new Map<string, number>();
  //   toolReasonByCwid — the best `scholar_tool` matching the query, for hits with no
  //     method-family reason, only while SEARCH_PEOPLE_METHOD_TOOLS boosts tool names.
  const toolReasonByCwid = new Map<string, MatchaToolFact>();
  const matchedTopicSlugs = new Set<string>();
  const topicLabelByMatchedSlug = new Map<string, string>();
  const topicLabelBySlug = new Map<string, string>();
  //   areaCountsByCwid — #2071 (E1b) — the topic line's per-scholar distinct-pub
  //     count in the matched area, resolved QUERY-TIME (one batched
  //     `publicationTopic.groupBy` over the page cwids, scoped to the topics
  //     THIS query resolved to) instead of read from the index-time `_source`
  //     total. Mirrors `methodPubCountByCwid` above. Populated only when at
  //     least one topic matched, so a non-topic query adds zero queries.
  const areaCountsByCwid = new Map<string, Record<string, number>>();
  if (matchAwareContext && pageCwids.length > 0) {
    const family = matchAwareContext.methodFamily;
    if (family) {
      // The overlay gate forces sensitive loading (#824 §4c): the public people
      // surface must exclude #801-sensitive families regardless of the runtime
      // sensitivity flag. SKIP the whole query when the resolved family is not
      // publicly visible — suppressed/sensitive must never surface here.
      const gate = await loadFamilyOverlayGate({ forceSensitive: true });
      if (isFamilyPubliclyVisible(family.supercategory, family.familyLabel, gate)) {
        const rows = await prisma.scholarFamily.findMany({
          where: {
            cwid: { in: pageCwids },
            supercategory: family.supercategory,
            familyLabel: family.familyLabel,
            scholar: { deletedAt: null, status: "active" },
          },
          select: { cwid: true, familyLabel: true, exemplarTools: true },
        });
        for (const row of rows) {
          // One row per (cwid, family) via the @@unique, so first-wins is exact.
          if (methodReasonByCwid.has(row.cwid)) continue;
          methodReasonByCwid.set(row.cwid, {
            family: row.familyLabel,
            // Raw kept so the ResultEvidence path can apply the denser
            // `refineExemplarTools` cleaning (Case A).
            rawTools: row.exemplarTools,
          });
        }

        // The method line's DENOMINATOR — a second batched query over the same page,
        // reusing the SAME `gate` object loaded above (the loader hits two overlay
        // tables; calling it twice for one request would double that for nothing).
        //
        // Unlike the query above this one is NOT filtered to the resolved family: the
        // denominator is "how many of this scholar's publications are method-indexed
        // AT ALL", which is the union across every family they are in. `methodFamily`
        // narrows the NUMERATOR, not the pool it is a share of.
        //
        // Skipped entirely when nobody on the page carries the resolved family — no
        // method line will render, so no denominator is needed and the off path stays
        // at exactly today's query count.
        //
        // ponytail: this is a per-page query-time union rather than an index-time
        // integer. If it ever shows up in search latency, precompute it next to
        // `methodFamilyCounts` in `buildPeopleDoc` (lib/search-index-docs.ts) and it
        // becomes a `_source` read with no query at all — but that costs a people-index
        // rebuild + alias swap PER ENV before the honest denominator can ship anywhere,
        // which is why it is not the first move. Query-time works in both envs today.
        if (methodReasonByCwid.size > 0) {
          const memberRows = await prisma.scholarFamily.findMany({
            where: {
              cwid: { in: pageCwids },
              scholar: { deletedAt: null, status: "active" },
            },
            select: { cwid: true, supercategory: true, familyLabel: true, pmids: true },
          });
          for (const [cwid, n] of methodIndexedPubCounts(memberRows, gate))
            methodPubCountByCwid.set(cwid, n);
        }
      }
    }

    const topics = matchAwareContext.topics ?? [];
    for (const t of topics) {
      if (t.slug) {
        matchedTopicSlugs.add(t.slug);
        topicLabelByMatchedSlug.set(t.slug, t.label);
      }
    }

    // #2071 (E1b) — the topic evidence line's count, resolved query-time. Scoped
    // to the topics THIS query resolved to (never the scholar's full area list),
    // which is also every slug `pickMatchedAreaIndex` below can ever read (it
    // only compares slugs that intersect `matchedTopicSlugs` in the first
    // place), so nothing wider is fetched.
    if (matchedTopicSlugs.size > 0) {
      const areaRows = await prisma.publicationTopic.groupBy({
        by: ["cwid", "parentTopicId"],
        where: {
          cwid: { in: pageCwids },
          parentTopicId: { in: Array.from(matchedTopicSlugs) },
        },
        _count: { pmid: true },
      });
      for (const row of areaRows) {
        let m = areaCountsByCwid.get(row.cwid);
        if (!m) {
          m = {};
          areaCountsByCwid.set(row.cwid, m);
        }
        m[row.parentTopicId] = row._count.pmid;
      }
    }

    // Real `Topic.id`→`Topic.label` map for the humanized-areas fallback (no
    // under_scores). `areasOfInterest` is a space-join of `Topic.id` slugs, so a
    // single `topic.findMany` resolves every area to its curated label; unknown
    // slugs fall back to `humanizeAreaSlug`.
    const topicLabelMap = await loadTopicLabelMap();
    for (const [id, label] of topicLabelMap) topicLabelBySlug.set(id, label);
  }

  // A hit that methodTools lifted but no method family explains gets its best matching tool
  // as the method line, so the card says why it is there. Same public gate as the index. Runs with or
  // without a match-aware context: a query like "two-photon" resolves none.
  if (pageCwids.length > 0 && resolvePeopleMethodToolsWeight() > 0) {
    const unexplained = pageCwids.filter((c) => !methodReasonByCwid.has(c));
    if (unexplained.length > 0) {
      // Fail-soft: a reason line is decoration; its lookup failing must not fail the search.
      const tools = await loadMatchaTools(unexplained, [contentQuery], false, {
        publicOnly: true,
      }).catch((err) => {
        console.warn("methodTools reason line skipped:", err);
        return new Map<string, { methodTools?: MatchaToolFact[] }>();
      });
      for (const [cwid, t] of tools) {
        const best = t.methodTools?.[0];
        if (best) toolReasonByCwid.set(cwid, best);
      }
    }
  }
  return {
    methodReasonByCwid,
    methodPubCountByCwid,
    toolReasonByCwid,
    matchedTopicSlugs,
    topicLabelByMatchedSlug,
    topicLabelBySlug,
    areaCountsByCwid,
  };
}

async function loadGrantMatches(
  plan: PeopleSearchPlan,
  pageCwids: string[],
): Promise<PeopleHitLookups["grantMatchByCwid"]> {
  const { opts, trimmed, meshDescendantUis } = plan;
  // #1412 perf — ONE page-level funding agg replaces the per-card
  // `/api/scholar/[cwid]/grants` fan-out (worst exactly on a multi-grant-PI result
  // set — every card is grant-heavy). Only with a non-empty
  // query. `evidenceGrantQuery` mirrors the /grants route's `stripDeprioritized` input,
  // and the minimal MeshResolution mirrors what the card passed to /grants — so the
  // eager count matches the records the card later fetches on expand.
  const evidenceGrantQuery = opts.contentQuery?.trim() || trimmed;
  return evidenceGrantQuery.length > 0 && pageCwids.length > 0
    ? await investigatorGrantMatchCounts({
        q: evidenceGrantQuery,
        cwids: pageCwids,
        meshResolution:
          resolveFundingConceptGrants() && meshDescendantUis.length > 0
            ? {
                descriptorUi: opts.meshDescriptorUi ?? meshDescendantUis[0],
                name: opts.meshDescriptorName ?? "",
                matchedForm: opts.meshDescriptorName ?? "",
                confidence: "exact",
                scopeNote: null,
                entryTerms: [],
                curatedTopicAnchors: [],
                descendantUis: meshDescendantUis,
              }
            : null,
      })
    : new Map<string, { count: number; taggedCount: number; indexedCount: number }>();
}

async function searchPeopleCore(opts: SearchPeopleCoreOpts): Promise<PeopleSearchResult> {
  const plan = planPeopleSearch(opts);
  const {
    trimmed,
    meshDescendantUis,
    grantAxisOn,
    meshConceptEligible,
    exactWordNarrowing,
    conceptPrecount,
  } = plan;

  // D-10 topic pre-filter: resolve cwids via Prisma before hitting OpenSearch.
  // This ensures the search is scoped to scholars attributed to the topic regardless
  // of whether the OpenSearch index has a dedicated topic field. Pre-filtered at the DB layer.
  let topicCwidFilter: string[] | undefined;
  if (opts.topic && opts.topic.length > 0) {
    const topicCwidRows = await prisma.publicationTopic.groupBy({
      by: ["cwid"],
      where: {
        parentTopicId: opts.topic,
        scholar: { deletedAt: null, status: "active" },
      },
      _count: { _all: true },
    });
    const topicCwids = topicCwidRows.map((r: { cwid: string }) => r.cwid);
    // Edge case: no scholars match the topic — return empty result without hitting OpenSearch.
    if (topicCwids.length === 0) {
      return emptyPeopleResult(plan, 0);
    }
    topicCwidFilter = topicCwids;
  }

  // #921 / #1951 — the two id lookups the plan can ask for.
  const grantMatchedCwids = grantAxisOn ? await collectGrantMatchedCwids(meshDescendantUis) : [];
  const [exactPubCwids, exactGrantCwids] = exactWordNarrowing
    ? await Promise.all([
        collectCwidsByLiteralText(
          PUBLICATIONS_INDEX,
          "wcmAuthorCwids",
          ["title^4", "abstract^1"],
          trimmed,
        ),
        collectCwidsByLiteralText(
          FUNDING_INDEX,
          "wcmInvestigatorCwids",
          ["title^4", "abstract^1", "keywordsText^1"],
          trimmed,
        ),
      ])
    : [[], []];
  const lookups: PeopleSearchLookups = {
    topicCwids: topicCwidFilter,
    grantMatchedCwids,
    exactPubCwids,
    exactGrantCwids,
  };

  // #726 — whether the sparse-result admission is on. Read by the next body built, and by
  // the reason gate below.
  let conceptEscalated = false;
  const runCount = async () =>
    (
      (
        await searchClient().search({
          index: PEOPLE_INDEX,
          body: buildPeopleCountBody(plan, lookups, conceptEscalated) as object,
        })
      ).body as unknown as { hits: { total: { value: number } } }
    ).hits.total.value;
  const runSearch = () =>
    searchClient().search({
      index: PEOPLE_INDEX,
      body: buildPeopleSearchBody(plan, lookups, conceptEscalated) as object,
    });

  // Flag-ON (`=on`): a dedicated size:0 pre-count of the LEXICAL predicate
  // gates the escalation up front, so the count/full bodies built below
  // dispatch once (already escalated when sparse). Flag-OFF (default): skip the
  // dedicated pre-count — the reordered count-only and full paths below read
  // the main search's own total (already track_total_hits) and re-run escalated
  // only on sparse, dropping this hop on the common non-sparse case (the win).
  if (meshConceptEligible && conceptPrecount) {
    conceptEscalated = (await runCount()) < MESH_ESCALATION_THRESHOLD;
  }

  // Perf — count-only fast path (inactive tab). `hits.total.value` reflects
  // the query predicate (must + always-on filters); scoring, post_filter,
  // aggs, and highlight don't change it, so a bare size:0 query returns the
  // same total the full search would, far cheaper. Returns the same empty
  // shape as the no-topic short-circuit above.
  if (opts.countOnly) {
    let total = await runCount();
    // Flag-OFF reorder: no up-front pre-count ran, so the
    // count above is the LEXICAL total. Escalate + re-count only when eligible
    // and sparse — the IDENTICAL deterministic decision the flag-on pre-count
    // makes, off the same lexical predicate and threshold, so the badge equals
    // the full list under BOTH flag states. (Flag-ON already escalated up
    // front when sparse, so `runCount` returned the escalated total in one hop
    // and this never fires.)
    if (
      meshConceptEligible &&
      !conceptPrecount &&
      total < MESH_ESCALATION_THRESHOLD
    ) {
      conceptEscalated = true;
      total = await runCount();
    }
    return emptyPeopleResult(plan, total);
  }

  let resp = await runSearch();

  // Flag-OFF reorder: the dispatch above ran the LEXICAL query (no up-front
  // pre-count). Read its own total — the body is track_total_hits — and, only
  // when eligible and sparse, re-run the full search escalated. Non-sparse is the
  // common case and stops at one dispatch (the win: the dedicated pre-count hop is
  // gone); the rare sparse path pays a second full search with aggs + hydration.
  // Flag-ON already escalated up front when sparse, so this never fires and the
  // single dispatch stands.
  if (meshConceptEligible && !conceptPrecount) {
    const lexicalTotal =
      (resp.body as unknown as { hits: { total: { value: number } } }).hits.total
        .value;
    if (lexicalTotal < MESH_ESCALATION_THRESHOLD) {
      conceptEscalated = true;
      resp = await runSearch();
    }
  }

  const r = resp.body as unknown as RawPeopleResponse;
  const pageCwids = r.hits.hits.map((h) => h._source.cwid);
  const { provenanceOn, provenanceUis } = provenanceOf(plan);
  const hitLookups: PeopleHitLookups = {
    provenanceLabels: provenanceOn ? await descriptorLabelsForUis(provenanceUis) : new Map(),
    ...(await loadReasonCounts(plan, r.hits.hits)),
    ...(await loadMatchAwareEvidence(plan, pageCwids)),
    grantMatchByCwid: await loadGrantMatches(plan, pageCwids),
  };
  return shapePeopleResult(plan, r, hitLookups, conceptEscalated);
}

// Pub-tab facet split — bound the facet (Request B) load so a wedged broad-
// concept agg can't tail past the #1017 7s nav watchdog and hard-reload the
// page. Same idiom as people-classifier-sets.ts `refreshWithTimeout` (#610): the
// underlying OpenSearch call can't be cancelled, so a timed-out one keeps running
// in the background — we just stop awaiting it and reject so the caller degrades
// to empty facets (and `cachedReasonAgg` does not cache the rejection, so the
// next request retries). Timer is unref'd and always cleared.
const PUB_FACET_TIMEOUT_MS = 5000;
function racePubFacetTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`pub facet agg exceeded ${PUB_FACET_TIMEOUT_MS}ms`)),
      PUB_FACET_TIMEOUT_MS,
    );
    timer.unref?.();
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Publications search. A thin wrapper over {@link searchPublicationsCore} that
 * adds the #2215 typo-tolerant zero-result fallback when the caller opts in with
 * `typoFallback: true` (see {@link searchPeople} for the contract). Not
 * attempted when a MeSH resolution is in play — the concept shapes own their
 * zero-result UX (#274 / #298 broad-text co-render). The retry keeps every
 * filter and the count-only mode, and swaps the §1.2 text clause for the fuzzy
 * one (`typoFuzzy`).
 */
export async function searchPublications(
  opts: SearchPublicationsOpts,
): Promise<PublicationsSearchResult> {
  return withTypoFallback({
    enabled: !!opts.typoFallback && !opts.meshResolution,
    q: opts.q,
    corpus: "publications",
    primary: () => searchPublicationsCore(opts),
    fuzzy: () =>
      searchPublicationsCore({
        ...opts,
        genericDemote: false,
        typoFuzzy: opts.typoFallback || "on",
      }),
  });
}

export type SearchPublicationsOpts = Omit<
  Parameters<typeof searchPublicationsCore>[0],
  "typoFuzzy"
>;

async function searchPublicationsCore(opts: {
  q: string;
  page?: number;
  sort?: PublicationsSort;
  /**
   * #2215 — opt in to the typo-tolerant zero-result fallback (see
   * {@link searchPublications}). Resolved by the caller from
   * `SEARCH_TYPO_FALLBACK`; absent ⇒ no fallback. Read only by the wrapper.
   */
  typoFallback?: TypoFallbackMode | false;
  /**
   * #2215 — INTERNAL (set only by the {@link searchPublications} wrapper's
   * retry): replace the §1.2 text clause with the fuzzy clause over
   * `typoFallbackFields("publications", mode)`.
   */
  typoFuzzy?: TypoFallbackMode;
  filters?: PublicationsFilters;
  /**
   * Issue #259 §5 — when set AND `SEARCH_PUB_TAB_CONCEPT_MODE=strict` (or
   * `=expanded` with `meshStrict: true`), the query is restructured as
   * `must(MeSH-evidence OR ReciterAI-evidence) + should(BM25 free-text)`.
   * Null/undefined → no restructure, byte-identical to the §1.2 shape.
   */
  meshResolution?: MeshResolution | null;
  /**
   * Issue #259 SPEC §5.1 + §6.1. When true AND the active concept mode is
   * `expanded`, the function falls back to today's `concept_filtered` /
   * `concept_fallback` body (chip's "Narrow to this concept only" opt-in).
   * Under `strict` mode this is a no-op (already strict); under `off` mode
   * this is ignored (resolution is suppressed upstream by the route handler
   * setting `meshResolution: null`, same pattern as `?mesh=off`).
   *
   * Source: `?mesh=strict` URL param, parsed in `app/api/search/route.ts`
   * and `app/(public)/search/page.tsx` via `parseMeshParam`.
   */
  meshStrict?: boolean;
  /**
   * Perf — count-only mode for the inactive search tabs. See the
   * `searchPeople` `countOnly` doc: skips the facet aggregations and the
   * Prisma author/co-author hydration (the dominant cost on this corpus),
   * returning just `total` for the tab badge. The total is computed from
   * the same query predicate, so the badge is identical to a full search.
   */
  countOnly?: boolean;
  /**
   * Perf — hits-only mode for the sparse/empty concept-fallback preview
   * (`#298`, gated by `resolveConceptFallbackSparseEnabled`). Like `countOnly`
   * it omits the OpenSearch `aggs` block and the ≤500-row facet
   * `scholar.findMany` (the wcmAuthors-bucket hydration) — the dominant cost —
   * but UNLIKE `countOnly` it keeps `size`, scoring, and per-hit hydration
   * (`fetchWcmAuthorsForPmids` / `fetchAuthorBylineForPmids` / impact) so the
   * returned `hits` render in the fallback preview. `total` + hit order are
   * byte-identical to a full search (same `query` / `post_filter` / sort);
   * `facets` come back empty (every reader is `?.… ?? []`) and the caller
   * discards them. Mentoring buckets are loaded only when a `mentoringPrograms`
   * filter is active (so the filtered total stays correct); otherwise the
   * stall-prone ReciterDB round-trip is skipped too.
   */
  hitsOnly?: boolean;
  /**
   * Issue #645 — injectable "current year" for the recency-decay origin (§7 of
   * the spec). Defaults to `new Date().getUTCFullYear()`. Tests pass a fixed
   * value so the emitted `gauss.year.origin` (and the §5.4 calibration) is
   * deterministic without leaning on fake timers.
   */
  nowYear?: number;
  /**
   * Issue #692 — generic-term demotion (mode `on`). When true and `contentQuery`
   * differs from the raw query, the BM25-over-surface-query clauses score on the
   * content query (full query discounted). The descriptor-name / MeSH-terms
   * clauses are unaffected (they already score on `resolution.name`). Default
   * false → byte-identical body.
   */
  genericDemote?: boolean;
  /** Issue #692 — query with deprioritized filler tokens removed (computed in
   *  the route). Only consumed when `genericDemote` is true. */
  contentQuery?: string;
  /**
   * `SEARCH_PUB_HIGHLIGHT` resolved at request time by the route. When true, the
   * body requests a `title` highlight (on the content query when demoting) and
   * each hit carries `titleHighlight`. Pure presentation metadata — it only adds
   * a `highlight` clause; the query predicate, scoring, and result set are
   * unchanged. Headless callers default to `false`.
   */
  highlightMatches?: boolean;
  /**
   * Issue #707 — `SEARCH_PUB_MATCH_PROVENANCE` resolved at request time. When
   * true and `meshResolution` is non-null, each hit tagged with the resolved
   * descriptor or a narrower descendant carries `matchProvenance`. Pure additive
   * metadata; no effect on the query, scoring, or result set. Default `false`.
   */
  matchProvenance?: boolean;
}): Promise<PublicationsSearchResult> {
  const { q, page = 0 } = opts;
  const sort = opts.sort ?? "relevance";
  const filters = opts.filters ?? {};
  const trimmed = q.trim();

  // Issue #692 — generic-term demotion, active only with a real content/full
  // split. Off → `contentQuery === trimmed` and every demote-gated clause keeps
  // its original inline shape.
  const demoteGeneric =
    opts.genericDemote === true &&
    !!opts.contentQuery &&
    opts.contentQuery !== trimmed;
  const contentQuery = demoteGeneric ? (opts.contentQuery as string) : trimmed;

  // SEARCH_PUB_HIGHLIGHT — request a title highlight so the row can show which
  // terms matched. Default-off ⇒ the body below is byte-identical to today.
  const highlightMatches = opts.highlightMatches === true;
  // #707 — the *significant* query for highlighting: the full query with the
  // 251-term academic-common set (`deprioritized-terms.json`) stripped, so a
  // near-stopword like "research" never lights up scattered across a title set
  // (where its document frequency makes the color carry no information). The
  // route always passes this as `contentQuery`; fall back to the full query when
  // a headless caller omits it, or when every token is generic (strip-to-empty).
  // Decoupled from `demoteGeneric` on purpose — gating highlights by term
  // significance is the right default regardless of the ranking-demote flag.
  const highlightSignificantQuery =
    opts.contentQuery && opts.contentQuery.length > 0 ? opts.contentQuery : trimmed;

  // Issue #259 §1.2 — pub-tab minimum_should_match floor. Now default-on
  // after prod verification of the >50% p95 cut for resolved-concept
  // queries (#261 shipped flag-off; this is the promised default flip).
  // Separate flag from SEARCH_PEOPLE_QUERY_RESTRUCTURE because spec §1.12
  // attaches surface-specific rollback triggers — pub-tab has the "p95 < 50"
  // over-tightening floor, people-tab has the count-cut acceptance — and
  // separable rollback means flipping one off without disturbing the other.
  // Set SEARCH_PUB_TAB_MSM=off as an emergency rollback without redeploying.
  const usePubMsm =
    (process.env.SEARCH_PUB_TAB_MSM ?? "on") === "on";

  // Issue #837 — Department facet. Default OFF; flipping requires the
  // publications index to have been reindexed with `wcmAuthorDepartments`
  // (reindex-then-flip). When off, the department filter is ignored and the
  // department facet aggregation is skipped (empty buckets), so a stale URL
  // param or a not-yet-reindexed cluster can't surface an empty rail.
  const useDepartmentFilter = resolvePublicationDepartmentFilter();

  // Issue #259 §5 / §7.1 — pub-tab concept mode. Three values:
  //   `strict`   — pre-PR-3 `concept_filtered` / `concept_fallback` admission
  //                shape (rollback target).
  //   `expanded` — §5.2 `concept_expanded` shape. MeSH adds, never gates.
  //                **Default since PR-4.**
  //   `off`      — pre-§1.6 fallback. `restructured_msm` for resolved queries
  //                (resolution is logged but not applied).
  // Resolution lives in `lib/api/search-flags.ts` so route handler + SSR
  // page agree.
  const conceptMode = resolveConceptMode();
  const resolution = opts.meshResolution ?? null;
  const meshStrict = opts.meshStrict ?? false;

  // Issue #259 §1.8 — impactScore display + three-way sort. Flag default-OFF;
  // flip requires the publications index to have been reindexed with the
  // new `impactScore` + `topicImpacts` fields. Flag controls API exposure
  // only: when off, hit-level `impactScore` and `conceptImpactScore` are
  // forced to null and new sort values (`impact` / `recency`) fall through
  // to relevance. ETL writes the fields unconditionally so flipping the
  // flag on requires no reindex if the data was already loaded with the
  // §1.8 ETL build.
  const useImpact =
    (process.env.SEARCH_PUB_TAB_IMPACT ?? "off") === "on";

  // Issue #645 — recency tilt on the Relevance sort. Resolved here (route
  // handler + SSR page share the resolver) so the server-rendered list and any
  // follow-up /api/search call rank identically. Only applied on the relevance
  // path (empty sortClause) below.
  const recencyMode = resolvePubRecencyMode();

  // Pub-tab perf — split the facet aggregation off the hit-list request (see
  // resolvePubFacetSplit). Off → the single combined body below, byte-identical.
  const facetSplit = resolvePubFacetSplit();

  let queryShape: PublicationsQueryShape;
  const must: Record<string, unknown>[] = [];
  const topLevelShould: Record<string, unknown>[] = [];

  if (trimmed.length === 0) {
    must.push({ match_all: {} });
    queryShape = usePubMsm ? "restructured_msm" : "legacy_multi_match";
  } else if (
    // §5.2 `concept_expanded` admission. Engaged only under:
    //   - flag = `expanded`
    //   - resolution non-null
    //   - chip-narrow opt-in NOT set (`?mesh=strict` would force strict)
    //   - `descendantUis` populated (PR 2's invariant guarantees ≥ 1; the
    //     length check is a belt-and-braces against malformed
    //     `terms { meshDescriptorUi: [] }` at OpenSearch).
    // The predicate lives in the branch condition (not inside the body)
    // so TypeScript narrows `resolution` to non-null AND an empty
    // descendant set falls through to the trailing `else`, where the
    // §1.2 builder + the `concept_expanded_invariant_violated` log fire
    // together as a single coherent fall-back.
    conceptMode === "expanded" &&
    resolution !== null &&
    !meshStrict &&
    resolution.descendantUis.length > 0
  ) {
    queryShape = "concept_expanded";
    // Clause 1: BM25 over the original surface query. Same fields/boosts
    // as the §1.2 multi_match — preserves token-coverage signal.
    // Issue #692 — score on the content query (full query discounted) when demoting.
    topLevelShould.push(
      demoteGeneric
        ? demoteScoringClause({
            contentQuery,
            fullQuery: trimmed,
            fields: [...PUBLICATION_FIELD_BOOSTS],
            type: "best_fields",
            msm: PUBLICATIONS_RESTRUCTURED_MSM,
            boost: 1,
          })
        : {
            multi_match: {
              query: trimmed,
              fields: [...PUBLICATION_FIELD_BOOSTS],
              type: "best_fields",
              operator: "or",
              minimum_should_match: PUBLICATIONS_RESTRUCTURED_MSM,
              boost: 1,
            },
          },
    );
    // Clause 2: parallel BM25 over the descriptor's canonical name. Token
    // count drawn from `resolution.name` only (NOT the entry-term list)
    // so msm is computed against name-tokens, avoiding cross-contamination
    // with the surface query's tokens (§5.5). Always emitted when
    // resolution is non-null — even when name === q (snapshot byte-stability).
    topLevelShould.push({
      multi_match: {
        query: resolution.name,
        fields: [...PUBLICATION_FIELD_BOOSTS],
        type: "best_fields",
        operator: "or",
        minimum_should_match: PUBLICATIONS_RESTRUCTURED_MSM,
        boost: 1,
      },
    });
    // Clause 3: terms on the descriptor + descendants. PR 2's eager
    // precompute populates `descendantUis` with self at index 0, bounded
    // at DESCENDANT_HARD_CAP (200). Issue #2096 — this is the ONE consumer
    // that reads the raised-cap `termsClauseDescendantUis` instead (falls
    // back to `descendantUis` for older fixtures / when the cap flag is
    // unset, so this is byte-identical to the pre-#2096 clause by default).
    // Every other reader of the resolved descriptor's descendant set (People
    // attribution/concept-scope gate, funding concept gate,
    // collectGrantMatchedCwids, getConceptScholarConcentration, the Matcha
    // grants spine) stays on `descendantUis` — deliberately not widened here.
    topLevelShould.push({
      terms: {
        meshDescriptorUi: resolution.termsClauseDescendantUis ?? resolution.descendantUis,
        boost: 8,
      },
    });
    // Clause 4: anchor terms, omitted when empty (§1.4 hasn't seeded
    // this descriptor yet, or it's a narrow leaf with no curated coverage).
    if (resolution.curatedTopicAnchors.length > 0) {
      topLevelShould.push({
        terms: {
          reciterParentTopicId: resolution.curatedTopicAnchors,
          boost: 6,
        },
      });
    }
    // No `must` clause: admission lives entirely in the top-level should
    // + minimum_should_match: 1 (emitted by the body assembly below). The
    // empty-must spread below omits the key, matching SPEC §5.2's literal
    // body.
  } else if (
    // §1.6 strict-admission path. Engaged under:
    //   - flag = `strict` with a resolution
    //   - flag = `expanded` with chip-narrow opt-in (`?mesh=strict`) and a resolution
    // Body byte-identical to today's prod `concept_filtered` / `concept_fallback`.
    resolution !== null &&
    (conceptMode === "strict" || (conceptMode === "expanded" && meshStrict))
  ) {
    // Path A: match_phrase chosen per spec footnote. The pre-merge probe
    // against pmid 25848412 verifies the analyzed `meshTerms` stream
    // injects position gaps between distinct MeSH terms so this works.
    const pathA = {
      match_phrase: { meshTerms: { query: resolution.name, boost: 8 } },
    };
    const evidenceShould: Record<string, unknown>[] = [pathA];
    if (resolution.curatedTopicAnchors.length > 0) {
      // Path B: ReciterAI evidence. Flat-score by design — a doc matching
      // N anchors scores the same as a doc matching 1. Admission is what
      // matters; ordering across the admitted set comes from the top-level
      // BM25 should-clause.
      evidenceShould.push({
        terms: {
          reciterParentTopicId: resolution.curatedTopicAnchors,
          boost: 6,
        },
      });
      queryShape = "concept_filtered";
    } else {
      // Anchors empty: Path A alone, admission is MeSH-only.
      queryShape = "concept_fallback";
    }
    must.push({
      bool: { should: evidenceShould, minimum_should_match: 1 },
    });
    // Issue #692 — score on the content query (full query discounted) when demoting.
    topLevelShould.push(
      demoteGeneric
        ? demoteScoringClause({
            contentQuery,
            fullQuery: trimmed,
            fields: [...PUBLICATION_FIELD_BOOSTS],
            type: "best_fields",
            msm: PUBLICATIONS_RESTRUCTURED_MSM,
          })
        : {
            multi_match: {
              query: trimmed,
              fields: [...PUBLICATION_FIELD_BOOSTS],
              type: "best_fields",
              operator: "or",
              minimum_should_match: PUBLICATIONS_RESTRUCTURED_MSM,
            },
          },
    );
  } else {
    // §1.2 path. Catches:
    //   - resolution null (mesh=off, no match, under-3-char)
    //   - conceptMode=off (with or without resolution)
    //   - PR 2 invariant violation: expanded + resolution + !meshStrict
    //     + empty `descendantUis`. The expanded branch's condition includes
    //     `descendantUis.length > 0`, so the empty case falls through to
    //     here. Log loudly before constructing the §1.2 body so the
    //     regression is observable (silent fall-through would mask a PR 2
    //     contract break).
    if (
      conceptMode === "expanded" &&
      resolution !== null &&
      !meshStrict &&
      resolution.descendantUis.length === 0
    ) {
      console.error(
        JSON.stringify({
          event: "concept_expanded_invariant_violated",
          reason: "empty_descendantUis",
          descriptorUi: resolution.descriptorUi,
          confidence: resolution.confidence,
        }),
      );
    }
    // Issue #692 — score on the content query (full query discounted) when demoting.
    // #2215 — the typo-fallback retry (wrapper-only) swaps in the fuzzy clause.
    must.push(
      opts.typoFuzzy
        ? buildTypoFuzzyClause(trimmed, typoFallbackFields("publications", opts.typoFuzzy))
        : demoteGeneric
        ? demoteScoringClause({
            contentQuery,
            fullQuery: trimmed,
            fields: [...PUBLICATION_FIELD_BOOSTS],
            type: "best_fields",
            msm: usePubMsm ? PUBLICATIONS_RESTRUCTURED_MSM : undefined,
          })
        : {
            multi_match: {
              query: trimmed,
              fields: [...PUBLICATION_FIELD_BOOSTS],
              type: "best_fields",
              ...(usePubMsm
                ? {
                    operator: "or",
                    minimum_should_match: PUBLICATIONS_RESTRUCTURED_MSM,
                  }
                : {}),
            },
          },
    );
    queryShape = usePubMsm ? "restructured_msm" : "legacy_multi_match";
  }

  // Build named filter clauses so per-facet aggs can re-apply every OTHER
  // axis (same excluding-self pattern as searchPeople).
  const yearClause = (() => {
    if (filters.yearMin === undefined && filters.yearMax === undefined) return null;
    const range: Record<string, number> = {};
    if (filters.yearMin !== undefined) range.gte = filters.yearMin;
    if (filters.yearMax !== undefined) range.lte = filters.yearMax;
    return { range: { year: range } };
  })();
  const publicationTypeClause = filters.publicationType
    ? { term: { publicationType: filters.publicationType } }
    : null;
  const journalClause = filters.journal && filters.journal.length > 0
    ? { terms: { "journal.keyword": filters.journal } }
    : null;
  const wcmRoleClause = filters.wcmAuthorRole && filters.wcmAuthorRole.length > 0
    ? { terms: { wcmAuthorPositions: filters.wcmAuthorRole } }
    : null;
  const wcmAuthorClause = filters.wcmAuthor && filters.wcmAuthor.length > 0
    ? { terms: { wcmAuthorCwids: filters.wcmAuthor } }
    : null;
  // Issue #837 — WCM-author department filter (union attribution). Gated on
  // the flag so the field's absence pre-reindex can never empty the result
  // set: off → null clause (axis ignored) even if a stale `?department=` URL
  // is present.
  const departmentClause =
    useDepartmentFilter && filters.department && filters.department.length > 0
      ? { terms: { wcmAuthorDepartments: filters.department } }
      : null;
  // Institution facet — same flag-gated, accept-but-no-op-while-off shape as
  // `departmentClause` (`SEARCH_PUB_INSTITUTION_FACET`).
  const institutionFacetOn = resolveSearchPubInstitutionFacet();
  const institutionClause =
    institutionFacetOn && filters.institution && filters.institution.length > 0
      ? { terms: { wcmAuthorInstitutions: filters.institution } }
      : null;
  // Translational stage facet — flag-gated like the two above: off → no
  // clause even if a stale `?translationalStage=` is present, so the field's
  // absence pre-reindex can never empty the result set. Values outside the
  // four displayable stages are dropped before they reach the query.
  const translationalStageFacetOn = resolveSearchPubsTranslationalStageFacet();
  const translationalStageValues = translationalStageFacetOn
    ? (filters.translationalStage ?? []).filter(isTranslationalStage)
    : [];
  const translationalStageClause =
    translationalStageValues.length > 0
      ? { terms: { translationalStage: translationalStageValues } }
      : null;
  // Mentoring activity facet — union the precomputed pmid sets for the
  // selected program buckets. Empty union (e.g. all programs empty) becomes
  // a match_none clause so a stale-cache state returns zero rows rather
  // than all rows.
  //
  // Load the buckets on the full faceted render (not just when filtering) so we
  // can compute per-bucket contextual counts for the sidebar (the mentoring
  // facet agg below). They're cached 10 min and the refresh is now time-capped,
  // so an unreachable ReciterDB degrades to empty buckets fast instead of
  // stalling the render.
  //
  // The count-only badge path (inactive tabs) returns at the `countOnly`
  // short-circuit below and never reads the buckets, so skip the load there
  // entirely. Otherwise every /search render pays the ReciterDB round-trip once
  // per inactive-tab badge -- and when ReciterDB is unreachable that burns the
  // mariadb pool's ~10s acquireTimeout on each, the root cause of the /search
  // SSR stall.
  const mentoringPrograms = filters.mentoringPrograms ?? [];
  // Perf (B4 hits-only fallback) — `getMentoringPmidBuckets()` is the ReciterDB
  // round-trip the comment above flags as the /search SSR stall source.
  // `countOnly` skips it (the badge never reads buckets); `hitsOnly` skips it
  // too UNLESS a mentoring filter is active, in which case the buckets are
  // needed to build `mentoringPmids` so the broad total/hits honor the filter
  // (an active filter with an empty bucket set collapses to `match_none` below).
  const mentoringBuckets =
    opts.countOnly || (opts.hitsOnly === true && mentoringPrograms.length === 0)
      ? EMPTY_MENTORING_BUCKETS
      : await getMentoringPmidBuckets();
  const mentoringPmids = mentoringPrograms.length > 0
    ? Array.from(new Set(mentoringPrograms.flatMap((p) => mentoringBuckets.byProgram[p] ?? [])))
    : [];
  const mentoringClause = mentoringPrograms.length > 0
    ? mentoringPmids.length > 0
      ? { terms: { pmid: mentoringPmids } }
      : { match_none: {} }
    : null;

  // Issue #396 — "Show only MeSH-tagged matches". A HARD query filter (placed
  // in `query.bool.filter` below, NOT `userAxisFilters`/`post_filter`): the
  // countOnly badge path reads only `query`, and the facet aggs are top-level
  // (scoped by `query`), so restricting here makes the tab badge, total, hits,
  // AND every facet count consistently mesh-only. `meshDescriptorUi` is an
  // OMIT-on-empty keyword field, so `exists` is an exact "has ≥1 MeSH term"
  // predicate. Gating already happened upstream (the route/page only set
  // `meshOnly` when the flag is on), so a null clause here keeps the body
  // byte-identical when off.
  const meshOnlyClause =
    filters.meshOnly === true ? { exists: { field: "meshDescriptorUi" } } : null;

  // Same split as searchPeople: all axes here are user-controlled, so they
  // all go in post_filter; the main query carries only the multi_match.
  // This lets each per-facet agg compute excluding-self counts without
  // being collapsed to the active selection.
  const userAxisFilters: Record<string, unknown>[] = [];
  if (yearClause) userAxisFilters.push(yearClause);
  if (publicationTypeClause) userAxisFilters.push(publicationTypeClause);
  if (journalClause) userAxisFilters.push(journalClause);
  if (wcmRoleClause) userAxisFilters.push(wcmRoleClause);
  if (wcmAuthorClause) userAxisFilters.push(wcmAuthorClause);
  if (departmentClause) userAxisFilters.push(departmentClause);
  if (institutionClause) userAxisFilters.push(institutionClause);
  if (translationalStageClause) userAxisFilters.push(translationalStageClause);
  if (mentoringClause) userAxisFilters.push(mentoringClause);

  const filtersExcept = (
    axis:
      | "year"
      | "publicationType"
      | "journal"
      | "wcmAuthorRole"
      | "wcmAuthor"
      | "department"
      | "institution"
      | "translationalStage"
      | "mentoring",
  ) => {
    const out: Record<string, unknown>[] = [];
    if (axis !== "year" && yearClause) out.push(yearClause);
    if (axis !== "publicationType" && publicationTypeClause) out.push(publicationTypeClause);
    if (axis !== "journal" && journalClause) out.push(journalClause);
    if (axis !== "wcmAuthorRole" && wcmRoleClause) out.push(wcmRoleClause);
    if (axis !== "wcmAuthor" && wcmAuthorClause) out.push(wcmAuthorClause);
    if (axis !== "department" && departmentClause) out.push(departmentClause);
    if (axis !== "institution" && institutionClause) out.push(institutionClause);
    if (axis !== "translationalStage" && translationalStageClause)
      out.push(translationalStageClause);
    if (axis !== "mentoring" && mentoringClause) out.push(mentoringClause);
    return out;
  };

  // Issue #259 §1.8 — pub-tab sort. Under the §1.8 flag the visible options
  // are Relevance / Impact / Recency; the legacy `year` and `citations`
  // values keep working for back-compat URLs regardless of flag state.
  // Off-flag callers passing `impact` or `recency` fall through to
  // relevance (no sort clause) — the new values aren't surfaced in the
  // dropdown when the flag is off, but a hand-crafted URL shouldn't 500.
  const sortClause: Record<string, "asc" | "desc">[] = [];
  if (sort === "year") {
    sortClause.push({ year: "desc" });
  } else if (sort === "citations") {
    sortClause.push({ citationCount: "desc" });
  } else if (useImpact && sort === "impact") {
    // impactScore desc; stable tiebreak on pmid so paging is deterministic
    // across pages where many docs share an impact value.
    sortClause.push({ impactScore: "desc" });
    sortClause.push({ pmid: "asc" });
  } else if (useImpact && sort === "recency") {
    // Spec §1.8: year desc, tiebreak on dateAddedToEntrez.
    sortClause.push({ year: "desc" });
    sortClause.push({ dateAddedToEntrez: "desc" });
  }

  // Issue #259 §5.2 / #1411 — facet aggs used to re-embed the admission clause so it
  // "mirrored" the main query (strict: `must`; concept_expanded: `should`+`msm:1`). But
  // every agg here is a top-level FILTER-CONTEXT aggregation, so it already runs inside
  // the main query's matched set — the admission is applied there. Re-embedding it in the
  // agg only re-evaluates the multi-clause admission per agg without moving a single
  // bucket count. So both modes now emit just `{ bool: { filter } }`, carrying only the
  // excluding-self `filter`; admission is inherited from query scope. Counts are
  // bucket-for-bucket identical (same theorem as the people/funding tabs).
  //
  // Scope caveat — filter-context only. Aggs that consume `_score` (`top_hits` sorted by
  // `_score`, `significant_terms`) WOULD depend on the admission clause's scoring and must
  // NOT use this helper — none exist today; a future one needs the explicit
  // `must: { match_all }` + `should` + `msm: 1` + `filter` scoring shape.
  const aggBoolFor = (filter: Record<string, unknown>[]): Record<string, unknown> => ({
    bool: { filter },
  });

  const query = {
    bool: {
      // §5.2 — `concept_expanded` admission lives entirely in the
      // top-level should, so `must` is empty in that branch. Spread
      // conditionally so the body omits the `must` key (matches SPEC
      // §5.2's literal). Strict / §1.2 paths always populate `must`,
      // so this is a no-op for them — strict-mode body remains
      // byte-identical to pre-PR-3 (§7.2 rollback target).
      ...(must.length > 0 ? { must } : {}),
      // §1.6 — top-level BM25 scoring clause under strict modes; empty
      // array spreads to nothing so the §1.2 path produces a byte-
      // identical body.
      ...(topLevelShould.length > 0 ? { should: topLevelShould } : {}),
      // §5.2 — minimum_should_match: 1 only under `concept_expanded`
      // (the only shape where should-as-admission carries msm at the
      // outer bool). Strict-mode top-level `should` is BM25-scoring-
      // only; adding msm there would break the §7.2 byte-identical
      // guarantee.
      ...(queryShape === "concept_expanded" ? { minimum_should_match: 1 } : {}),
      // Issue #396 — "Show only MeSH-tagged matches" HARD filter. Spread
      // conditionally so the body is BYTE-IDENTICAL when the filter is off
      // (the `filter` key is absent). Lives in the main `query.bool` (not
      // post_filter) so the countOnly badge, total, hits, and all top-level
      // facet aggs are restricted consistently.
      ...(meshOnlyClause ? { filter: [meshOnlyClause] } : {}),
    },
  };

  // Perf — count-only fast path (inactive tab). Same `query` as the full
  // body, so the badge total is identical; skips the facet aggregations and
  // the Prisma author / co-author hydration below.
  if (opts.countOnly) {
    const countResp = await searchClient().search({
      index: PUBLICATIONS_INDEX,
      body: { size: 0, track_total_hits: true, query } as object,
    });
    const total =
      (countResp.body as unknown as { hits: { total: { value: number } } })
        .hits.total.value;
    return {
      hits: [],
      total,
      page,
      pageSize: PAGE_SIZE,
      queryShape,
      meshDescendantSetSize: resolution?.descendantUis.length ?? null,
      meshAnchorCount: resolution?.curatedTopicAnchors.length ?? null,
      // §645 — count path scores nothing (size:0, unwrapped `query`), so the
      // tilt is reported as resolved-but-not-applied.
      recencyMode,
      recencyOriginYear: null,
      facets: {
        publicationTypes: [],
        journals: [],
        wcmAuthorRoles: { first: 0, senior: 0, middle: 0 },
        wcmAuthors: [],
        wcmAuthorsTotal: 0,
        mentoringPrograms: { md: 0, mdphd: 0, phd: 0, postdoc: 0, ecr: 0 },
        departments: [],
        institutions: [],
        translationalStages: [],
      },
    };
  }

  // Issue #645 — recency tilt. Wrap the relevance-path query in a
  // `function_score` Gaussian decay on `year` so keyword match stays primary
  // while recent papers get a bounded lift (§5 of the spec). Mirrors the
  // People-tab dept-leadership wrapper (`searchPeople`, same file): wrapping the
  // whole `query` object is shape-agnostic, so a stale paper admitted via a
  // MeSH descendant (concept_expanded) is damped too.
  //
  // Applied ONLY when:
  //   - the mode is not `off`, AND
  //   - this is the relevance path (no explicit sort). An explicit
  //     year/citations/impact/recency sort overrides `_score` anyway, so we
  //     skip the wrapper to keep those bodies byte-identical and avoid paying
  //     for scoring we'd discard.
  // The count path above is intentionally left on the unwrapped `query`.
  const applyRecency = recencyMode !== "off" && sortClause.length === 0;
  const recencyOriginYear = applyRecency
    ? opts.nowYear ?? new Date().getUTCFullYear()
    : null;
  // The gauss term is gated by an `exists: year` filter so a missing/null
  // `year` (rare; `publication.year` is nullable) contributes nothing rather
  // than OpenSearch's neutral 1.0 — under `gentle`'s additive `sum` that 1.0
  // would otherwise read as max freshness (1 + W·1 = 3×) and float unknown-date
  // papers to the top. With the filter, a missing-year doc falls back to the
  // constant floor (1×) under `gentle` and to the no-function neutral (1×)
  // under `strong`.
  const recencyGauss = {
    filter: { exists: { field: "year" } },
    gauss: {
      year: { origin: recencyOriginYear, offset: 2, scale: 8, decay: 0.5 },
    },
  };
  const scoredQuery = !applyRecency
    ? query
    : recencyMode === "gentle"
      ? {
          // final = bm25 × (1 + W·gauss),  W = 2  → multiplier ∈ [1, 3]
          function_score: {
            query,
            functions: [{ weight: 1 }, { ...recencyGauss, weight: 2 }],
            score_mode: "sum",
            boost_mode: "multiply",
          },
        }
      : {
          // `strong`: final = bm25 × gauss (no floor; damps old papers toward 0)
          function_score: {
            query,
            functions: [recencyGauss],
            score_mode: "multiply",
            boost_mode: "multiply",
          },
        };

  const body = {
    from: page * PAGE_SIZE,
    size: PAGE_SIZE,
    // Perf (#1407) — return only the fields the pub `Hit` mapper reads
    // (verified against the `Hit._source` type + the mapper below; mirrors the
    // people-search include list). Without this, OpenSearch ships the entire
    // `_source` per hit — the concatenated `meshTerms` labels, `authorNames`,
    // the nested `wcmAuthors` rows (author chips are re-hydrated from Prisma
    // via `fetchWcmAuthorsForPmids` anyway), `wcmAuthorCwids` /
    // `wcmAuthorPositions` / `wcmAuthorDepartments` / `reciterParentTopicId` /
    // `dateAddedToEntrez` — only to be discarded. Sorts, filters, and aggs run
    // on indexed doc values, not `_source`, so they are unaffected; highlight
    // fragments arrive on `hit.highlight`, independent of `_source`. The
    // `countOnly` fast path above is `size: 0` (no hits), so it needs no list.
    _source: [
      "pmid",
      "title",
      "journal",
      "year",
      "publicationType",
      "citationCount",
      "doi",
      "pmcid",
      "pubmedUrl",
      "impactScore",
      "topicImpacts",
      "impactJustification",
      "hasAbstract",
      "meshDescriptorUi",
      // Shown on the row; requested only while its flag is on.
      ...(translationalStageFacetOn ? ["translationalStage"] : []),
    ],
    // OpenSearch's default cap of 10000 short-circuits the total counter
    // and would make the subhead read "10,000 publications" even when
    // there are 90k+. Larger publications index (~90k docs) so this
    // counts a few thousand extra docs on broad queries, but it's needed
    // for an accurate count line.
    track_total_hits: true,
    // §645 — `scoredQuery` is the recency-wrapped query on the relevance path,
    // otherwise the plain `query`. Aggregations below keep using the unscored
    // `aggBoolFor` (counts don't need scoring), so facet counts are unaffected.
    query: scoredQuery,
    // post_filter applies all user-axis filters to hits AFTER the
    // aggregations run, so each per-facet agg can compute correct
    // excluding-self counts (see searchPeople for the rationale).
    ...(userAxisFilters.length > 0
      ? { post_filter: { bool: { filter: userAxisFilters } } }
      : {}),
    ...(sortClause.length > 0 ? { sort: sortClause } : {}),
    // SEARCH_PUB_HIGHLIGHT — mark the matched terms in the title so the row shows
    // why it matched. The `highlight_query` (always present, not the raw query)
    // does two things the naive per-token highlighter can't:
    //   1. Significance gating — `match` runs only the SIGNIFICANT query, so a
    //      near-stopword generic ("research") scattered through a title is never
    //      marked; it carries no information at academic-title document
    //      frequencies. (The match clauses are analyzed by the field analyzer,
    //      so the highlighter marks exactly the stemmed forms the ranker matched
    //      — no more, no less.)
    //   2. Phrase preference — `match_phrase` on the FULL query marks the
    //      contiguous typed phrase when it exists ("Microbiome Research"), so the
    //      highlight mirrors the phrase-boosted rank; scattered, only the
    //      discriminating token lights up.
    // The indexed title is short (and `pub_text` html_strips its PubMed
    // markup, so marks land on content, not tag names), so no analyzer-offset cap is
    // needed (unlike the People `publicationTitles` blob). Omitted when the flag
    // is off ⇒ body unchanged.
    ...(highlightMatches
      ? {
          highlight: {
            fields: { title: { number_of_fragments: 0 } },
            highlight_query: {
              bool: {
                should: [
                  { match_phrase: { title: trimmed } },
                  { match: { title: highlightSignificantQuery } },
                  // #2215 — on the typo-fallback retry the title matched a
                  // similar spelling, which the exact clauses above never mark.
                  // Names-only mode never admits on title, so it marks nothing here.
                  ...(opts.typoFuzzy === "on"
                    ? [{ match: { title: { query: trimmed, ...TYPO_FUZZY_PARAMS } } }]
                    : []),
                  // #1351 — also mark the RESOLVED concept term, so a title that
                  // matched via concept expansion (no literal term) still shows the
                  // term it actually matched on. Highlight-only; admission/rank
                  // unchanged. Omitted when no concept resolved.
                  ...(resolution?.name ? [{ match_phrase: { title: resolution.name } }] : []),
                ],
              },
            },
            pre_tags: ["<mark>"],
            post_tags: ["</mark>"],
          },
        }
      : {}),
    aggs: {
      publicationTypes: {
        filter: aggBoolFor(filtersExcept("publicationType")),
        aggs: { keys: { terms: { field: "publicationType", size: 15 } } },
      },
      // Top journals by count. 500 covers the mid-tail of any plausibly
      // broad query (e.g. ~1,300 distinct journals for q=cancer; the top
      // 500 by count own ≥99% of the result mass), while keeping the
      // payload trivially small. The client-side search-within in
      // JournalFacet narrows this list as the user types — beyond 500
      // they should sharpen the main query rather than scroll a facet.
      journals: {
        filter: aggBoolFor(filtersExcept("journal")),
        aggs: { keys: { terms: { field: "journal.keyword", size: 500 } } },
      },
      wcmRoleFirst: {
        filter: aggBoolFor([
          ...filtersExcept("wcmAuthorRole"),
          { term: { wcmAuthorPositions: "first" } },
        ]),
      },
      wcmRoleSenior: {
        filter: aggBoolFor([
          ...filtersExcept("wcmAuthorRole"),
          { term: { wcmAuthorPositions: "senior" } },
        ]),
      },
      wcmRoleMiddle: {
        filter: aggBoolFor([
          ...filtersExcept("wcmAuthorRole"),
          { term: { wcmAuthorPositions: "middle" } },
        ]),
      },
      // Issue #88 — Author facet. Top 500 mirrors the journal cap;
      // typeahead in the client narrows further. Cardinality sub-agg
      // surfaces the true distinct author count for the rail header
      // (`Author 1,619`) so users see the full scope of the facet.
      wcmAuthors: {
        filter: aggBoolFor(filtersExcept("wcmAuthor")),
        aggs: {
          keys: { terms: { field: "wcmAuthorCwids", size: 500 } },
          // §4.5 — near-exact 4000 is the priciest single sub-agg; the rail
          // header ("Author 1,619") tolerates ~1–2% error, so the facet-split
          // path drops to 1000. Flag-off keeps 4000 so the combined body is
          // byte-identical to today.
          total: {
            cardinality: {
              field: "wcmAuthorCwids",
              precision_threshold: facetSplit ? 1000 : 4000,
            },
          },
        },
      },
      // Issue #837 — Department facet. Top 200 mirrors the People-tab dept
      // facet cap (WCM has well under 200 departments). Gated on the flag: a
      // no-op `match_none` keeps the agg key present (so the response shape is
      // stable) while contributing zero buckets when the field isn't indexed
      // yet — the page renders no Department group, same as flag-off.
      ...(useDepartmentFilter
        ? {
            departments: {
              filter: aggBoolFor(filtersExcept("department")),
              aggs: { keys: { terms: { field: "wcmAuthorDepartments", size: 200 } } },
            },
          }
        : {}),
      // Institution facet agg, attached ONLY when `SEARCH_PUB_INSTITUTION_FACET`
      // is on (same absent-key-while-off posture as `departments`). size 50
      // gives headroom past the ~30 codes in `lib/institutions.ts`.
      ...(institutionFacetOn
        ? {
            institutions: {
              filter: aggBoolFor(filtersExcept("institution")),
              aggs: { keys: { terms: { field: "wcmAuthorInstitutions", size: 50 } } },
            },
          }
        : {}),
      // Translational stage facet agg, attached ONLY when
      // `SEARCH_PUBS_TRANSLATIONAL_STAGE_FACET` is on (same absent-key-while-off
      // posture). The field holds at most the four displayable stages.
      ...(translationalStageFacetOn
        ? {
            translationalStages: {
              filter: aggBoolFor(filtersExcept("translationalStage")),
              aggs: {
                keys: {
                  terms: { field: "translationalStage", size: TRANSLATIONAL_STAGES.length },
                },
              },
            },
          }
        : {}),
      // Mentoring activity facet — contextual counts per program bucket.
      // One named filters-of-filters agg with 5 sub-buckets, each scoped to
      // the bucket's pmids + filtersExcept("mentoring") + the q-bound must.
      // Empty buckets become match_none so OpenSearch doesn't choke on
      // `terms: { pmid: [] }`.
      mentoringPrograms: {
        filters: {
          filters: (Object.keys(mentoringBuckets.byProgram) as MentoringProgramKey[]).reduce(
            (acc, key) => {
              const bucketPmids = mentoringBuckets.byProgram[key];
              acc[key] =
                bucketPmids.length > 0
                  ? aggBoolFor([
                      ...filtersExcept("mentoring"),
                      { terms: { pmid: bucketPmids } },
                    ])
                  : { bool: { must_not: [{ match_all: {} }] } };
              return acc;
            },
            {} as Record<MentoringProgramKey, Record<string, unknown>>,
          ),
        },
      },
    },
  };

  // Perf (B4 hits-only fallback) — drop the `aggs` block from the request when
  // the caller only needs total + hits (sparse-concept preview). Same `query` /
  // `post_filter` / `sort` / `size`, so `total` and the hit order are identical
  // to a full search; only the server-side facet aggregations are skipped.
  // Mirrors the `countOnly` short-circuit above, but keeps `size` and hit
  // emission. The facet `scholar.findMany` is skipped separately below.
  const skipAggs = opts.hitsOnly === true;
  const { aggs: aggsBlock, ...bodyNoAggs } = body;

  type Hit = {
    _score?: number; // #1329 — surfaced raw onto PublicationHit.relevanceScore.
    _source: {
      pmid: string;
      title: string;
      journal: string | null;
      year: number | null;
      publicationType: string | null;
      citationCount: number;
      doi: string | null;
      pmcid: string | null;
      pubmedUrl: string | null;
      // Issue #259 §1.8 — both optional in `_source`: ETL omits them on pubs
      // with zero non-null impact rows (OMIT-on-empty contract).
      impactScore?: number;
      topicImpacts?: Array<{ parentTopicId: string; impactScore: number }>;
      // Issue #316 PR-C follow-up — optional pass-through justification text.
      impactJustification?: string;
      // Whether the pub has an abstract; the text itself is lazy-loaded from the DB.
      hasAbstract: boolean;
      // Issue #707 — descriptor UIs this publication is tagged with (#259 uses
      // them for the concept-mode `terms { meshDescriptorUi }` clause). Read for
      // the match-provenance path; kept in the `_source` include list above.
      meshDescriptorUi?: string[];
      // Display-ready stage; omitted on docs with none.
      translationalStage?: string;
    };
    // SEARCH_PUB_HIGHLIGHT — `title` highlight fragment (whole field, marked),
    // present only when the flag is on and the title matched.
    highlight?: { title?: string[] };
  };
  type Bucket = { key: string; doc_count: number };
  type PubAggregations = {
    publicationTypes?: { keys: { buckets: Bucket[] } };
    journals?: { keys: { buckets: Bucket[] } };
    wcmRoleFirst?: { doc_count: number };
    wcmRoleSenior?: { doc_count: number };
    wcmRoleMiddle?: { doc_count: number };
    wcmAuthors?: {
      keys: { buckets: Bucket[] };
      total: { value: number };
    };
    // Issue #837 — present only when SEARCH_PUB_DEPARTMENT_FILTER is on.
    departments?: { keys: { buckets: Bucket[] } };
    // Present only when SEARCH_PUB_INSTITUTION_FACET is on.
    institutions?: { keys: { buckets: Bucket[] } };
    // Present only when SEARCH_PUBS_TRANSLATIONAL_STAGE_FACET is on.
    translationalStages?: { keys: { buckets: Bucket[] } };
    mentoringPrograms?: {
      buckets: Record<MentoringProgramKey, { doc_count: number }>;
    };
  };
  type PubSearchResponse = {
    hits: { hits: Hit[]; total: { value: number } };
    aggregations?: PubAggregations;
  };

  let r: PubSearchResponse;
  if (facetSplit && !skipAggs) {
    // §4.1 — decouple the facet aggregation from the hit list. Request A (hits)
    // and Request B (facets) run in parallel; B is cached on the facet-
    // determining inputs only (counts are page- AND sort-invariant) and time-
    // capped, so paginating/re-sorting the same query pays only A's cost and a
    // wedged agg degrades to empty facets rather than hanging the nav.
    //
    // Request B uses the UNSCORED `query` (not `scoredQuery`): the recency
    // function_score never reaches the filter-context aggs, and `query` still
    // carries the #396 meshOnly hard filter (`query.bool.filter`) that a
    // match_all would drop. post_filter is omitted — each agg already scopes
    // itself via `filtersExcept(axis)`, so post_filter was never part of agg
    // scope. `total` stays on Request A (it keeps track_total_hits+post_filter).
    const facetKey =
      "pub-facets:" +
      JSON.stringify([
        query,
        userAxisFilters,
        useDepartmentFilter,
        // The stage agg is attached only while its flag is on.
        translationalStageFacetOn,
        // The mentoring agg embeds per-program pmid lists that aren't otherwise
        // in the key; fingerprint their size so a ReciterDB recovery
        // (empty→full buckets) busts the cache instead of serving zero
        // mentoring counts for the TTL. ponytail: a count-equal-but-content-
        // changed bucket set collides — bounded by the 5-min TTL, harmless.
        Object.values(mentoringBuckets.byProgram).reduce((n, a) => n + a.length, 0),
      ]);
    const [hitsResp, facetAggs] = await Promise.all([
      searchClient().search({
        index: PUBLICATIONS_INDEX,
        body: bodyNoAggs as object,
      }),
      // A timed-out/rejected load is not cached (cachedReasonAgg only stores
      // resolved values), so the catch degrades to empty facets and the next
      // request retries — same contract as the People reason-agg.
      cachedReasonAgg<PubAggregations | null>(facetKey, () =>
        racePubFacetTimeout(
          searchClient()
            .search({
              index: PUBLICATIONS_INDEX,
              body: { size: 0, query, aggs: aggsBlock } as object,
            })
            .then(
              (resp) =>
                (resp.body as unknown as { aggregations?: PubAggregations })
                  .aggregations ?? null,
            ),
        ),
      ).catch(() => null),
    ]);
    const hitsBody = hitsResp.body as unknown as {
      hits: { hits: Hit[]; total: { value: number } };
    };
    r = { hits: hitsBody.hits, aggregations: facetAggs ?? undefined };
  } else {
    // Combined single request — byte-identical to the pre-split body when the
    // flag is off. `hitsOnly` (sparse-concept preview) also lands here and drops
    // the aggs block via `bodyNoAggs`.
    const resp = await searchClient().search({
      index: PUBLICATIONS_INDEX,
      body: (skipAggs ? bodyNoAggs : body) as object,
    });
    r = resp.body as unknown as PubSearchResponse;
  }

  // Issue #88 — hydrate Author facet buckets with display name + slug +
  // avatar in a single Prisma round trip. Active selections may not
  // appear in the top-500 result set, so include them in the lookup so
  // the rail can pin them with a real label rather than the bare CWID.
  const authorBuckets = r.aggregations?.wcmAuthors?.keys.buckets ?? [];
  const facetCwids = new Set(authorBuckets.map((b) => b.key));
  if (filters.wcmAuthor) for (const c of filters.wcmAuthor) facetCwids.add(c);
  const facetCwidList = Array.from(facetCwids);
  // The page's pmids (for the chip-data hydration below). Computed up here so
  // the facet-scholar lookup and the author-chip lookup — independent reads,
  // one against Prisma, one against publication_author — issue concurrently
  // rather than serially. `fetchAuthorBylineForPmids` stays sequential after
  // this resolves; it depends on `wcmAuthorsByPmid`.
  const pmids = r.hits.hits.map((h) => h._source.pmid);
  const [scholarRows, wcmAuthorsByPmid] = await Promise.all([
    // Perf (B4 hits-only fallback) — skip the ≤500-row facet hydration when the
    // caller discards facets; the per-hit `fetchWcmAuthorsForPmids` below
    // (bounded to PAGE_SIZE) still runs so the preview rows render. With aggs
    // skipped `facetCwidList` is already empty, so this gate is self-documenting.
    opts.hitsOnly === true || facetCwidList.length === 0
      ? Promise.resolve(
          [] as {
            cwid: string;
            preferredName: string;
            slug: string;
            roleCategory: string | null;
          }[],
        )
      : prisma.scholar.findMany({
          // #2267 — the #536 carve, both halves. `wcmAuthorCwids` (the indexed
          // field these buckets key on) is built in lib/search-index-docs.ts
          // with NO role carve, so the aggregation hands us hidden identity
          // classes and this is the only gate on the path. `publicRoleWhere()`
          // is the population half; `isPubliclyDisplayed` below is the
          // fail-closed half — the denylist cannot name an out-of-band
          // suffixed role, and a facet chip mints a profile link.
          where: {
            cwid: { in: facetCwidList },
            deletedAt: null,
            status: "active",
            ...publicRoleWhere(),
          },
          select: {
            cwid: true,
            preferredName: true,
            slug: true,
            roleCategory: true,
          },
        }),
    // Enrich hits with topic-page-style chip data (avatar + isFirst/isLast)
    // by querying publication_author for the page's pmids. Bounded to PAGE_SIZE.
    fetchWcmAuthorsForPmids(pmids),
  ]);
  // #2267 — filter at the MAP, not per consumer: both the bucket path below and
  // the pinned-selection path (`filters.wcmAuthor`, which hydrates regardless of
  // top-500 membership and is therefore a per-CWID lookup) read through this one
  // map, and both already handle a missing entry. One gate, no second call site
  // to forget.
  const scholarByCwid = new Map(
    scholarRows
      .filter((s) => isPubliclyDisplayed(s.roleCategory))
      .map((s) => [s.cwid, s]),
  );
  const wcmAuthorBuckets: WcmAuthorFacetBucket[] = authorBuckets.flatMap((b) => {
    const s = scholarByCwid.get(b.key);
    if (!s) return []; // scholar deleted/suppressed since the index was built
    return [{
      cwid: s.cwid,
      displayName: s.preferredName,
      slug: s.slug,
      count: b.doc_count,
    }];
  });
  // Always surface active selections in the bucket list so the rail can
  // render them in the pinned section even when other filters knocked
  // their count to zero (or to a value below the top-500 cutoff).
  if (filters.wcmAuthor) {
    const present = new Set(wcmAuthorBuckets.map((b) => b.cwid));
    for (const cwid of filters.wcmAuthor) {
      if (present.has(cwid)) continue;
      const s = scholarByCwid.get(cwid);
      if (!s) continue;
      wcmAuthorBuckets.push({
        cwid: s.cwid,
        displayName: s.preferredName,
        slug: s.slug,
        count: 0,
      });
    }
  }

  // `pmids` + `wcmAuthorsByPmid` (the topic-page-style chip data) were resolved
  // above in the same Promise.all as the facet-scholar lookup.

  // Issue #718 — a row whose displayable WCM author list is empty (its sole
  // confirmed WCM author was soft-deleted / left WCM) would otherwise render with
  // no author line at all. Hydrate a suppression-safe unstructured byline for just
  // those pmids so the row keeps attribution. Emptiness is measured against the
  // same `cwid+slug+headshot` predicate the per-hit chip map applies below.
  // #1026 — a hidden-class co-author (soft-deleted doctoral student) can be
  // slug-less; it still renders as a NON-LINKED chip, so it counts as a
  // displayable author. When the flag is off no such author is in the hydration,
  // so the `|| !isPubliclyDisplayed(...)` branch never matches and behavior is
  // byte-identical to the prior `cwid && slug && img` predicate.
  const hasDisplayableAuthor = (pmid: string): boolean =>
    (wcmAuthorsByPmid.get(pmid) ?? []).some(
      (a) =>
        a.cwid &&
        // `!= null`, not truthy: "" is a known no-photo author (headshotUrl),
        // still a displayable chip that renders initials.
        a.identityImageEndpoint != null &&
        (a.slug || !isPubliclyDisplayed(a.roleCategory)),
    );
  const authorsFallbackByPmid = await fetchAuthorBylineForPmids(
    pmids.filter((p) => !hasDisplayableAuthor(p)),
  );

  // Issue #259 §1.8 — anchored-topic set for "Concept impact" computation.
  // Empty Set when the §1.8 flag is off, when no MeSH resolved, or when
  // the resolved descriptor has no curated anchors (`curatedTopicAnchors`
  // empty per §1.4). In all three cases `conceptImpactScore` falls
  // through to null and the row renders the "Impact" fallback.
  const anchorSet =
    useImpact && resolution && resolution.curatedTopicAnchors.length > 0
      ? new Set(resolution.curatedTopicAnchors)
      : new Set<string>();

  // Issue #707 — MeSH match provenance, the publications twin of #688. Only when
  // the flag is on and the query resolved to a descriptor with at least one
  // descendant (so there's a tree to subsume). Labels for the whole descendant
  // set are resolved once, then intersected per hit by `computeMatchProvenance`
  // against the publication's own `meshDescriptorUi`.
  const pubProvenanceOn =
    opts.matchProvenance === true &&
    resolution != null &&
    resolution.descendantUis.length > 1 &&
    resolution.name.length > 0;
  const pubProvenanceLabels = pubProvenanceOn
    ? await descriptorLabelsForUis(resolution!.descendantUis)
    : new Map<string, string>();

  return {
    hits: r.hits.hits.map((h) => {
      const enriched = wcmAuthorsByPmid.get(h._source.pmid) ?? [];
      // #1026 — keep slug-less hidden-class co-authors (soft-deleted doctoral
      // students); their slug passes through as null so the chip renders
      // NON-LINKED. Flag-off → no such author is hydrated, so the predicate is
      // equivalent to the prior `cwid && slug && img`.
      const wcmAuthors = enriched.flatMap((a) =>
        a.cwid && a.identityImageEndpoint != null && (a.slug || !isPubliclyDisplayed(a.roleCategory))
          ? [
              {
                name: a.name,
                cwid: a.cwid,
                slug: a.slug,
                identityImageEndpoint: a.identityImageEndpoint,
                isFirst: a.isFirst,
                isLast: a.isLast,
                roleCategory: a.roleCategory,
              },
            ]
          : [],
      );
      // Compute per-hit impact display fields. Flag-off short-circuits to
      // both-null so legacy callers see unchanged shape.
      let impactScore: number | null = null;
      let conceptImpactScore: number | null = null;
      let impactJustification: string | null = null;
      if (useImpact) {
        impactScore = h._source.impactScore ?? null;
        const ti = h._source.topicImpacts;
        if (anchorSet.size > 0 && ti && ti.length > 0) {
          let max: number | null = null;
          for (const t of ti) {
            if (!anchorSet.has(t.parentTopicId)) continue;
            if (max === null || t.impactScore > max) max = t.impactScore;
          }
          conceptImpactScore = max;
        }
        // Only surface justification text when there's a score for it to
        // explain, matching the same gating used on /topics (#316 PR-C).
        if (
          impactScore !== null &&
          typeof h._source.impactJustification === "string" &&
          h._source.impactJustification.length > 0
        ) {
          impactJustification = h._source.impactJustification;
        }
      }
      return {
        // #1329 — raw OpenSearch relevance, surfaced for downstream weighting.
        relevanceScore: h._score ?? undefined,
        pmid: h._source.pmid,
        title: h._source.title,
        titleHighlight: h.highlight?.title?.[0] ?? null,
        journal: h._source.journal,
        year: h._source.year,
        publicationType: h._source.publicationType,
        citationCount: h._source.citationCount,
        doi: h._source.doi,
        pmcid: h._source.pmcid,
        pubmedUrl: h._source.pubmedUrl,
        wcmAuthors,
        // Issue #718 — byline only when there is no displayable chip; chips win.
        authorsFallback:
          wcmAuthors.length === 0
            ? (authorsFallbackByPmid.get(h._source.pmid) ?? null)
            : null,
        impactScore,
        conceptImpactScore,
        impactJustification,
        hasAbstract: h._source.hasAbstract,
        matchProvenance: pubProvenanceOn
          ? computeMatchProvenance({
              publicationMeshUi: h._source.meshDescriptorUi,
              descendantUis: resolution!.descendantUis,
              parentTerm: resolution!.name,
              labels: pubProvenanceLabels,
            })
          : undefined,
        ...(translationalStageFacetOn && isTranslationalStage(h._source.translationalStage)
          ? { translationalStage: h._source.translationalStage }
          : {}),
      };
    }),
    total: r.hits.total.value,
    page,
    pageSize: PAGE_SIZE,
    queryShape,
    meshDescendantSetSize: resolution?.descendantUis.length ?? null,
    meshAnchorCount: resolution?.curatedTopicAnchors.length ?? null,
    recencyMode,
    recencyOriginYear,
    facets: {
      publicationTypes: (r.aggregations?.publicationTypes?.keys.buckets ?? []).map((b) => ({
        value: b.key,
        count: b.doc_count,
      })),
      journals: (r.aggregations?.journals?.keys.buckets ?? []).map((b) => ({
        value: b.key,
        count: b.doc_count,
      })),
      wcmAuthorRoles: {
        first: r.aggregations?.wcmRoleFirst?.doc_count ?? 0,
        senior: r.aggregations?.wcmRoleSenior?.doc_count ?? 0,
        middle: r.aggregations?.wcmRoleMiddle?.doc_count ?? 0,
      },
      wcmAuthors: wcmAuthorBuckets,
      wcmAuthorsTotal: r.aggregations?.wcmAuthors?.total.value ?? 0,
      mentoringPrograms: {
        md: r.aggregations?.mentoringPrograms?.buckets.md.doc_count ?? 0,
        mdphd: r.aggregations?.mentoringPrograms?.buckets.mdphd.doc_count ?? 0,
        phd: r.aggregations?.mentoringPrograms?.buckets.phd.doc_count ?? 0,
        postdoc: r.aggregations?.mentoringPrograms?.buckets.postdoc.doc_count ?? 0,
        ecr: r.aggregations?.mentoringPrograms?.buckets.ecr.doc_count ?? 0,
      },
      // Issue #837 — Department buckets (empty when the flag is off, so the
      // page renders no Department group).
      departments: (r.aggregations?.departments?.keys.buckets ?? []).map((b) => ({
        value: b.key,
        count: b.doc_count,
      })),
      // Institution facet — `[]` (never omitted) while the flag is off / pre-reindex.
      institutions: (r.aggregations?.institutions?.keys.buckets ?? []).map((b) => ({
        value: b.key,
        count: b.doc_count,
      })),
      // Translational stage facet — fixed T0 → T3-4 order (not count order),
      // non-zero stages only; `[]` while the flag is off / pre-reindex.
      translationalStages: orderTranslationalStageBuckets(
        r.aggregations?.translationalStages?.keys.buckets ?? [],
      ),
    },
  };
}

/** Terms-agg buckets → facet rows in the fixed stage order, dropping zero
 *  counts and any key that is not one of the four displayable stages. */
function orderTranslationalStageBuckets(
  buckets: ReadonlyArray<{ key: string; doc_count: number }>,
): SearchFacetBucket[] {
  const countByStage = new Map(buckets.map((b) => [b.key, b.doc_count]));
  return TRANSLATIONAL_STAGES.flatMap((stage) => {
    const count = countByStage.get(stage) ?? 0;
    return count > 0 ? [{ value: stage, count }] : [];
  });
}

/**
 * Autocomplete suggestions (spec line 184: fires on 2 chars).
 * Returns up to `size` distinct suggestions from the people index.
 *
 * #2484 — `skip_duplicates: true` DOES NOT WORK on this cluster and must stay
 * off. `buildPeopleDoc` (lib/search-index-docs.ts) indexes a last-name-only
 * `nameSuggest` input (weight 95) whose surface text is just the surname, so
 * scholars sharing a surname tie on identical text. `skip_duplicates: true`
 * was meant to collapse that tie to one survivor per distinct text while
 * still falling through to each scholar's other, lower-weight inputs — but
 * measured directly against staging's live OpenSearch (raw `client.search`,
 * bypassing this function), it instead drops the other ties ENTIRELY and
 * never backfills, at ANY `completion.size` (confirmed identical at size 5
 * and size 25 — this is not a fetch-depth/windowing problem, an earlier
 * version of this fix wrongly assumed it was and shipped an over-fetch that
 * measurably changed nothing). With `skip_duplicates: false` on the same
 * query, all tied scholars come back correctly, pre-sorted by weight
 * descending. So: leave `skip_duplicates` off, and do the DEDUPE OURSELVES
 * by `_id` (cwid) below — a single scholar can legitimately supply multiple
 * matching options for one prefix (e.g. both their "Bender" and
 * "Bender, Heidi Bender" inputs), which our own first-seen-wins loop
 * collapses correctly.
 */
export async function suggestNames(prefix: string, size = 5): Promise<
  Array<{
    text: string;
    slug: string;
    cwid: string;
    primaryTitle: string | null;
    primaryDepartment: string | null;
    personType: string | null;
    lastNameSort: string | null;
    pubCountBucket: number;
  }>
> {
  const trimmed = prefix.trim();
  if (trimmed.length < 2) return [];

  // Over-fetch: a scholar can match more than once for a given prefix (their
  // surname-only input AND their "Last, Full Name" input), and our own dedupe
  // below collapses those — request some headroom so `size` distinct people
  // still fit after that collapse. `skip_duplicates` stays OFF; see #2484 doc
  // comment above for why it can't be relied on here.
  const completionSize = size * 5;

  const resp = await searchClient().search({
    index: PEOPLE_INDEX,
    body: {
      size: 0,
      suggest: {
        scholar: {
          prefix: trimmed,
          completion: { field: "nameSuggest", size: completionSize, skip_duplicates: false },
        },
      },
      _source: false,
    },
  });

  type SuggestOption = { text: string; _index: string; _id: string };
  type SuggestEntry = { options: SuggestOption[] };
  const rawOptions = (resp.body as unknown as { suggest?: { scholar?: SuggestEntry[] } })
    .suggest?.scholar?.[0]?.options ?? [];

  if (rawOptions.length === 0) return [];

  // Dedupe by cwid (`_id`) — a single scholar can supply multiple surviving
  // options (e.g. both the surname-only and "Last, Full Name" inputs). Options
  // arrive pre-sorted by weight descending, so first-seen = highest-weight
  // match for that person. Then truncate to the caller-facing `size` so the
  // mget below — and this function's external contract — are unaffected by
  // the larger internal fetch.
  const seenCwids = new Set<string>();
  const suggestPayload: SuggestOption[] = [];
  for (const o of rawOptions) {
    if (seenCwids.has(o._id)) continue;
    seenCwids.add(o._id);
    suggestPayload.push(o);
    if (suggestPayload.length >= size) break;
  }

  const cwids = suggestPayload.map((o) => o._id);
  // Perf (#1881) — restrict the mget to the 7 scalars the mapper below reads.
  // Without this the autocomplete endpoint (fires per keystroke) ships each
  // person's entire `_source` — concatenated publication abstracts, mesh blobs,
  // and the `enabled:false` precomputed fields — 100 KB–1 MB per prolific doc ×
  // up to 5, to read <1 KB. Same #1407 `_source` anti-pattern. The include list
  // mirrors `MGetDoc["_source"]` below exactly, so the mapped output is
  // byte-identical.
  const mget = await searchClient().mget({
    index: PEOPLE_INDEX,
    body: { ids: cwids },
    _source_includes: [
      "slug",
      "preferredName",
      "primaryTitle",
      "primaryDepartment",
      "personType",
      "lastNameSort",
      "pubCountBucket",
    ],
  });
  type MGetDoc = {
    _id: string;
    _source?: {
      slug?: string;
      preferredName?: string;
      primaryTitle?: string | null;
      primaryDepartment?: string | null;
      personType?: string | null;
      lastNameSort?: string | null;
      pubCountBucket?: number;
    };
  };
  const sourceByCwid = new Map<string, MGetDoc["_source"]>();
  for (const d of (mget.body as unknown as { docs: MGetDoc[] }).docs) {
    if (d._source) sourceByCwid.set(d._id, d._source);
  }

  return suggestPayload.map((o) => {
    const src = sourceByCwid.get(o._id);
    // The completion suggester returns whichever input string matched the
    // prefix — for the last-name variant ("Wolchok") that's the bare last
    // token, which renders awkwardly in the dropdown. Prefer the doc's
    // canonical preferredName (which already includes any postnominal); fall
    // back to the matched text when the doc isn't in mget.
    return {
      text: src?.preferredName ?? o.text,
      cwid: o._id,
      slug: src?.slug ?? "",
      primaryTitle: src?.primaryTitle ?? null,
      primaryDepartment: src?.primaryDepartment ?? null,
      personType: src?.personType ?? null,
      lastNameSort: src?.lastNameSort ?? null,
      // #254 §10 — the §6 primary tiebreak key. Defaults to 0 (lowest) for a
      // doc missing the field (pre-reindex index) so it can never outrank a
      // bucketed peer; degrades to the v1 role→name→cwid order when every row
      // is 0.
      pubCountBucket: src?.pubCountBucket ?? 0,
    };
  });
}

export type EntityKind =
  | "person"
  | "topic"
  | "subtopic"
  | "department"
  | "division"
  | "center"
  | "institute"
  // #824 — a method-family suggestion (rust "Method" badge) linking to the
  // cross-scholar family page. Gated behind `isMethodPagesEnabled()` AND the
  // #800/#801 overlay gate, so suppressed/sensitive families never suggest.
  | "method"
  // #878 — a MeSH-concept suggestion (indigo "Concept" badge) linking to the
  // existing concept search. Gated behind `resolveSearchSuggestMeshConcept()`
  // inside `suggestMeshConcepts`, so when off no concept candidate is produced.
  | "concept";

export type EntitySuggestion = {
  kind: EntityKind;
  title: string;
  subtitle?: string;
  href: string;
  /** Present for `person` rows; powers avatar / future enrichment. */
  cwid?: string;
  /** Present for `person` rows; raw role-category code (e.g.
   *  "full_time_faculty"). Rendered as a chip in the dropdown via
   *  `formatRoleCategory`. */
  roleCategory?: string;
};

/**
 * #824 — a resolved method-family autocomplete candidate. Carries the stable
 * `(supercategory, familyLabel)` identity plus the latest `familyId` (for the URL
 * suffix) and a distinct-scholar count for the subtitle.
 */
type MethodFamilyCandidate = {
  supercategory: string;
  familyId: string;
  familyLabel: string;
  scholarCount: number;
};

/**
 * #824 — method-family autocomplete candidates. Returns `[]` UNLESS the Method
 * pages flag (`isMethodPagesEnabled()`) is on, so when off this contributes
 * NOTHING — no candidates, no `"method"` plausibility hit, no badge.
 *
 * #863 — a family also surfaces when the typed term matches one of its MEMBER
 * TOOL names (e.g. "CRISPR" → the family that contains the CRISPR tools, even
 * when the family label itself doesn't contain the word). `scholar_tool.category`
 * is the tool's `method_family_label` (etl/tools/scholar-tool-mapper-s3), i.e.
 * the same string surfaced as `scholar_family.familyLabel` — so a contains-match
 * over `toolName` resolves to family labels we can OR into the family groupBy.
 *
 * SECURITY: every candidate passes the shared #800/#801 overlay gate
 * (`loadFamilyOverlayGate` + `isFamilyPubliclyVisible`), so #800-suppressed and
 * #801-sensitive families are removed BEFORE they can surface in search. Distinct
 * by the stable `(supercategory, familyLabel)` identity (one row per family),
 * with the latest `familyId` for the URL suffix and a distinct-scholar count for
 * the subtitle — both cheap groupBys bounded by the contains-match fetch size.
 */
export async function loadMethodFamilyCandidates(
  trimmed: string,
  fetchN: number,
): Promise<MethodFamilyCandidate[]> {
  if (!isMethodPagesEnabled()) return [];

  // #863 — resolve families via a member-tool-name match. `scholar_tool` has no
  // family id, but its `category` IS the family label, so a contains-match over
  // `toolName` yields the family labels to OR into the groupBy below. Distinct on
  // `category` and bounded by `take` so the worst case is a single capped scan,
  // not one per matching tool row.
  const toolMatches = await prisma.scholarTool.findMany({
    where: { toolName: { contains: trimmed }, category: { not: null } },
    select: { category: true },
    distinct: ["category"],
    take: Math.max(fetchN * 4, fetchN),
  });
  const toolFamilyLabels = toolMatches
    .map((t) => t.category)
    .filter((c): c is string => Boolean(c));

  // One row per stable (supercategory, familyLabel) family; latest familyId for
  // the URL suffix; distinct-scholar count for the subtitle. `_count.cwid` over a
  // `(supercategory, familyLabel)` groupBy = distinct scholars (the table is
  // `@@unique([cwid, familyId])`, one row per (cwid, family)). Over-fetch a little
  // (fetchN * 4) before the overlay gate so a suppressed/sensitive family doesn't
  // starve the visible set below `fetchN`. The OR adds families matched only by a
  // member tool name (#863) alongside the label-contains match.
  const groups = await prisma.scholarFamily.groupBy({
    by: ["supercategory", "familyLabel"],
    where: {
      OR: [
        { familyLabel: { contains: trimmed } },
        ...(toolFamilyLabels.length > 0
          ? [{ familyLabel: { in: toolFamilyLabels } }]
          : []),
      ],
    },
    _max: { familyId: true },
    _count: { cwid: true },
    orderBy: { _count: { cwid: "desc" } },
    take: Math.max(fetchN * 4, fetchN),
  });
  if (groups.length === 0) return [];

  // Shared overlay gate — drop suppressed/sensitive families before they suggest.
  const gate = await loadFamilyOverlayGate();
  const out: MethodFamilyCandidate[] = [];
  for (const g of groups) {
    if (!isFamilyPubliclyVisible(g.supercategory, g.familyLabel, gate)) continue;
    out.push({
      supercategory: g.supercategory,
      familyId: g._max.familyId ?? "",
      familyLabel: g.familyLabel,
      scholarCount: g._count.cwid,
    });
    if (out.length >= fetchN) break;
  }
  return out;
}

const FINDER_SUBAREA_CAP = 3;
const FINDER_TOTAL_CAP = 6;

/**
 * The home page's "Find a method" typeahead: subareas first, then method
 * families, each prefix-matches-first. Separate from `suggestEntities` so the
 * hero autocomplete's ranking (#231) and telemetry stay untouched. Subarea rows
 * read "Area · N scholars" like the family rows; N is distinct active scholars
 * over `publication_topic` (2020+ only by construction), omitted when the pair
 * has no row (#2218 — missing is not zero).
 */
export async function suggestMethodFinder(prefix: string): Promise<EntitySuggestion[]> {
  const q = prefix.trim();
  if (q.length < 2) return [];
  const lower = q.toLowerCase();
  const rank = (s: string) => {
    const i = s.toLowerCase().indexOf(lower);
    return i === 0 ? 0 : i > 0 ? 1 : 2; // 2 = matched via a member tool name
  };

  const [subsR, famsR] = await Promise.allSettled([
    prisma.subtopic.findMany({
      where: { label: { contains: q } }, // label, not displayName — see suggestEntities (D-19)
      orderBy: { label: "asc" },
      take: FINDER_SUBAREA_CAP * 2,
      select: { id: true, label: true, displayName: true, parentTopicId: true, parentTopic: { select: { label: true } } },
    }),
    loadMethodFamilyCandidates(q, FINDER_TOTAL_CAP),
  ]);
  const subs = dedupeFirstByKey(subsR.status === "fulfilled" ? subsR.value : [], (s) =>
    (s.displayName?.trim() || s.label).toLowerCase(),
  )
    .map((s) => ({ ...s, title: s.displayName?.trim() || s.label }))
    .sort((a, b) => rank(a.title) - rank(b.title))
    .slice(0, FINDER_SUBAREA_CAP);
  const fams = (famsR.status === "fulfilled" ? famsR.value : []).sort(
    (a, b) => rank(a.familyLabel) - rank(b.familyLabel) || b.scholarCount - a.scholarCount,
  );

  const scholars = new Map<string, number>();
  if (subs.length > 0) {
    const rows = (await prisma
      .$queryRawUnsafe(
        `SELECT pt.parent_topic_id AS p, pt.primary_subtopic_id AS s, COUNT(DISTINCT pt.cwid) AS n
           FROM publication_topic pt
           JOIN scholar sc ON sc.cwid = pt.cwid
          WHERE sc.deleted_at IS NULL AND sc.status = 'active'
            AND (${subs.map(() => "(pt.parent_topic_id = ? AND pt.primary_subtopic_id = ?)").join(" OR ")})
          GROUP BY pt.parent_topic_id, pt.primary_subtopic_id`,
        ...subs.flatMap((s) => [s.parentTopicId, s.id]),
      )
      .catch(() => [])) as Array<{ p: string; s: string; n: number | bigint }>;
    for (const r of rows) scholars.set(`${r.p}::${r.s}`, Number(r.n));
  }

  const plural = (n: number) => `${n.toLocaleString()} ${n === 1 ? "scholar" : "scholars"}`;
  const out: EntitySuggestion[] = subs.map((s) => {
    const n = scholars.get(`${s.parentTopicId}::${s.id}`);
    const area = s.parentTopic?.label ?? "Subarea";
    return {
      kind: "subtopic",
      title: s.title,
      subtitle: n ? `${area} · ${plural(n)}` : area,
      href: `/topics/${s.parentTopicId}?subtopic=${encodeURIComponent(s.id)}#publications`,
    };
  });
  for (const m of fams) {
    if (out.length >= FINDER_TOTAL_CAP) break;
    const sc = supercategoryLabel(m.supercategory);
    out.push({
      kind: "method",
      title: m.familyLabel,
      subtitle: m.scholarCount ? `${sc} · ${plural(m.scholarCount)}` : sc,
      href: methodFamilyPath(m.supercategory, m.familyId, m.familyLabel),
    });
  }
  return out;
}

/**
 * Mixed-entity autocomplete: returns people, topics, subtopics, departments,
 * divisions, centers, and (flag-gated, #824) method families in a single ranked
 * list.
 *
 * Two paths, gated by `SEARCH_RANKING_V2`:
 *   - `on` (default): #231 v1 algorithm — plausibility predicates, query-shape
 *     classifier, full-name carve-out, deterministic person tiebreak, 12-row
 *     position-anchored cap fill. Fetches up to 5 per source.
 *   - `off`: legacy path — fixed kind order, per-source `perKind` cap (default
 *     3). Kill switch for v1.
 *
 * The flag check lives here rather than at the route so any caller of
 * `suggestEntities` shares the same dispatch.
 */
export async function suggestEntities(
  prefix: string,
  perKind = 3,
): Promise<EntitySuggestion[]> {
  const trimmed = prefix.trim();
  if (trimmed.length < 2) return [];

  const useV2 = (process.env.SEARCH_RANKING_V2 ?? "on") !== "off";
  const fetchN = useV2 ? 5 : perKind;

  const [
    peopleR,
    topicsR,
    subtopicsR,
    departmentsR,
    divisionsR,
    centersR,
    methodsR,
    conceptsR,
  ] = await Promise.allSettled([
      suggestNames(trimmed, fetchN),
      prisma.topic.findMany({
        where: { label: { contains: trimmed } },
        orderBy: { label: "asc" },
        take: fetchN,
        select: { id: true, label: true },
      }),
      prisma.subtopic.findMany({
        // Search-on-label is intentional. `label` is the synthesis/retrieval-
        // canonical field per D-19; users typing research-domain words match
        // it more reliably than the UI-stylized `display_name`. Switching to
        // displayName for matching would shrink hit counts AND introduce
        // D-19-forbidden retrieval over UI fields. Render uses display_name;
        // matching uses label.
        where: { label: { contains: trimmed } },
        orderBy: { label: "asc" },
        take: fetchN,
        select: {
          id: true,
          label: true,
          displayName: true,
          shortDescription: true,
          parentTopicId: true,
          parentTopic: { select: { label: true } },
        },
      }),
      prisma.department.findMany({
        where: { AND: [{ name: { contains: trimmed } }, PUBLIC_DEPARTMENT_WHERE] },
        orderBy: { name: "asc" },
        take: fetchN,
        select: { slug: true, name: true, scholarCount: true },
      }),
      prisma.division.findMany({
        where: { name: { contains: trimmed }, ...PUBLIC_DIVISION_WHERE },
        orderBy: { name: "asc" },
        take: fetchN,
        select: {
          slug: true,
          name: true,
          scholarCount: true,
          department: { select: { slug: true, name: true } },
        },
      }),
      prisma.center.findMany({
        where: { name: { contains: trimmed } },
        orderBy: { name: "asc" },
        take: fetchN,
        select: {
          slug: true,
          name: true,
          scholarCount: true,
          centerType: true,
        },
      }),
      // #824 — method-family candidates, flag-gated + overlay-gated inside the
      // helper (off ⇒ `[]`, so no slot leaks when the Method pages flag is off).
      loadMethodFamilyCandidates(trimmed, fetchN),
      // #878 — MeSH-concept candidates, flag-gated inside the helper (off ⇒ `[]`,
      // so no slot leaks when `SEARCH_SUGGEST_MESH_CONCEPT` is off). The cold
      // getMeshMap precompute is contained by allSettled — a slow/cold load
      // contributes zero rows instead of blocking or 500-ing the dropdown.
      suggestMeshConcepts(trimmed, fetchN),
    ]);

  // §7 — allSettled means one slow/broken source contributes zero rows
  // instead of 500-ing the dropdown.
  const unwrap = <T>(r: PromiseSettledResult<T>, fallback: T): T =>
    r.status === "fulfilled" ? r.value : fallback;
  const people = unwrap(peopleR, [] as Awaited<ReturnType<typeof suggestNames>>);
  const topics = unwrap(topicsR, [] as Array<{ id: string; label: string }>);
  // #1257 — distinct subtopic records reuse the same display_name under
  // different parents; collapse to one row per rendered title (the label-asc
  // fetch order makes "first wins" deterministic) so the dropdown stops
  // repeating a subarea. Key matches subtopicToSuggestion's title fallback.
  const subtopics = dedupeFirstByKey(
    unwrap(
      subtopicsR,
      [] as Array<{
        id: string;
        label: string;
        displayName: string | null;
        shortDescription: string | null;
        parentTopicId: string;
        parentTopic: { label: string } | null;
      }>,
    ),
    (s) => (s.displayName?.trim() || s.label?.trim() || s.id).toLowerCase(),
  );
  const departments = unwrap(
    departmentsR,
    [] as Array<{ slug: string; name: string; scholarCount: number }>,
  );
  const divisions = unwrap(
    divisionsR,
    [] as Array<{
      slug: string;
      name: string;
      scholarCount: number;
      department: { slug: string; name: string } | null;
    }>,
  );
  const centers = unwrap(
    centersR,
    [] as Array<{
      slug: string;
      name: string;
      scholarCount: number;
      centerType: string;
    }>,
  );
  // #824 — method families. Empty when the Method pages flag is off (the helper
  // returns `[]`) or the source rejected — no candidates contributed either way.
  const methods = unwrap(methodsR, [] as MethodFamilyCandidate[]);
  // #878 — MeSH concepts. Empty when the flag is off (the helper returns `[]`)
  // or the source rejected / map was cold — no candidates contributed either way.
  const concepts = unwrap(conceptsR, [] as MeshConceptCandidate[]);

  type PersonRow = Awaited<ReturnType<typeof suggestNames>>[number];
  type TopicRow = (typeof topics)[number];
  type SubtopicRow = (typeof subtopics)[number];
  type DeptRow = (typeof departments)[number];
  type DivisionRow = (typeof divisions)[number];
  type CenterRow = (typeof centers)[number];
  type MethodRow = (typeof methods)[number];
  type ConceptRow = (typeof concepts)[number];

  const personToSuggestion = (p: PersonRow): EntitySuggestion | null => {
    if (!p.slug) return null;
    const subParts = [p.primaryTitle, p.primaryDepartment].filter(
      (s): s is string => Boolean(s),
    );
    return {
      kind: "person",
      title: p.text,
      subtitle: subParts.join(" · ") || undefined,
      href: profilePath(p.slug),
      cwid: p.cwid,
      roleCategory: p.personType ?? undefined,
    };
  };
  const topicToSuggestion = (t: TopicRow): EntitySuggestion => ({
    kind: "topic",
    title: t.label,
    subtitle: "Research topic",
    href: `/topics/${t.id}`,
  });
  const subtopicToSuggestion = (s: SubtopicRow): EntitySuggestion => {
    // D-09 universal fallback for the suggestion title.
    const title = s.displayName?.trim() || s.label?.trim() || s.id;
    // D-07: short_description is the autocomplete subtitle source for subtopic
    // entries. When the artifact's short_description is empty (legacy/long-tail
    // not yet relabeled), fall back to "Subtopic in {parent}" — more useful
    // than blank space, consistent with Phase 3 D-06 absence-as-default (no
    // generic absence-placeholder string).
    const trimmedShort = s.shortDescription?.trim();
    const subtitle = trimmedShort
      ? trimmedShort
      : s.parentTopic
        ? `Subtopic in ${s.parentTopic.label}`
        : "Subtopic";
    return {
      kind: "subtopic",
      title,
      subtitle,
      href: `/topics/${s.parentTopicId}?subtopic=${encodeURIComponent(s.id)}#publications`,
    };
  };
  const deptToSuggestion = (d: DeptRow): EntitySuggestion => ({
    kind: "department",
    title: d.name,
    subtitle: d.scholarCount
      ? `Department · ${d.scholarCount.toLocaleString()} scholars`
      : "Department",
    href: `/departments/${d.slug}`,
  });
  const divisionToSuggestion = (d: DivisionRow): EntitySuggestion | null => {
    if (!d.department) return null;
    return {
      kind: "division",
      title: d.name,
      subtitle: `Division of ${d.department.name}`,
      href: `/departments/${d.department.slug}/divisions/${d.slug}`,
    };
  };
  const centerToSuggestion = (c: CenterRow): EntitySuggestion => {
    const isInstitute = c.centerType === "institute";
    const kindLabel = isInstitute ? "Institute" : "Center";
    return {
      kind: isInstitute ? "institute" : "center",
      title: c.name,
      subtitle: c.scholarCount
        ? `${kindLabel} · ${c.scholarCount.toLocaleString()} members`
        : kindLabel,
      href: `/centers/${c.slug}`,
    };
  };
  // #824 — method-family row. Title = the family label; subtitle = the
  // supercategory display label (+ distinct-scholar count when present); href =
  // the cross-scholar family page. The candidate already passed the flag + overlay
  // gate in `loadMethodFamilyCandidates`, so this builder is render-only.
  const familyToSuggestion = (m: MethodRow): EntitySuggestion => {
    const sc = supercategoryLabel(m.supercategory);
    const subtitle = m.scholarCount
      ? `${sc} · ${m.scholarCount.toLocaleString()} ${m.scholarCount === 1 ? "scholar" : "scholars"}`
      : sc;
    return {
      kind: "method",
      title: m.familyLabel,
      subtitle,
      href: methodFamilyPath(m.supercategory, m.familyId, m.familyLabel),
    };
  };
  // #878 — MeSH-concept row. Title = the canonical descriptor name; subtitle
  // notes the concept and, for a synonym/entry-term match, the verbatim form the
  // query hit (so `FACS` reads "MeSH concept · via \"FACS\""); href = a bare
  // `/search?q=<name>`, which re-runs `resolveMeshDescriptor` on the results page
  // in default expanded mode (the existing concept search). The candidate already
  // passed the flag gate in `suggestMeshConcepts`, so this builder is render-only.
  const conceptToSuggestion = (c: ConceptRow): EntitySuggestion => ({
    kind: "concept",
    title: c.name,
    subtitle:
      c.confidence === "entry-term"
        ? `MeSH concept · via "${c.matchedForm}"`
        : "MeSH concept",
    // `suggest` tags the click for the usage rollup (typed vs suggested terms).
    href: searchHref(c.name, "suggest"),
  });

  if (!useV2) {
    // Legacy path — fixed order, per-source `perKind` cap. Kept reachable via
    // `SEARCH_RANKING_V2=off` as a kill switch.
    const out: EntitySuggestion[] = [];
    for (const p of people.slice(0, perKind)) {
      const s = personToSuggestion(p);
      if (s) out.push(s);
    }
    for (const t of topics.slice(0, perKind)) out.push(topicToSuggestion(t));
    for (const s of subtopics.slice(0, perKind)) out.push(subtopicToSuggestion(s));
    for (const d of departments.slice(0, perKind)) out.push(deptToSuggestion(d));
    for (const d of divisions.slice(0, perKind)) {
      const s = divisionToSuggestion(d);
      if (s) out.push(s);
    }
    for (const c of centers.slice(0, perKind)) out.push(centerToSuggestion(c));
    // #824 — method families (empty when the flag is off). Appended after the
    // base kinds in the legacy fixed-order path.
    for (const m of methods.slice(0, perKind)) out.push(familyToSuggestion(m));
    // #878 — MeSH concepts (empty when the flag is off). Appended last in the
    // legacy fixed-order path.
    for (const c of concepts.slice(0, perKind)) out.push(conceptToSuggestion(c));
    return out;
  }

  // v1 ranking — §1..§6 from #231.
  const peopleSorted = tiebreakPeople(people);

  // §3 carve-out: if the query is a full-name match against a single person,
  // collapse the dropdown to one row.
  const carveOut = tryFullNameCarveOut(trimmed, peopleSorted);
  if (carveOut) {
    const s = personToSuggestion(carveOut);
    return s ? [s] : [];
  }

  // Prisma sources return contains-matches in alphabetical order. Promote rows
  // whose primary field starts with the prefix to the front of each source so
  // the lead row in the dropdown is the prefix match, not the alpha-first
  // contains-match. People come from OS-scored completion suggester and don't
  // need this.
  const topicsPromoted = promoteStartsWith(topics, trimmed, (r) => r.label);
  const subtopicsPromoted = promoteStartsWith(subtopics, trimmed, (r) => r.label);
  const departmentsPromoted = promoteStartsWith(departments, trimmed, (r) => r.name, "tokenwise");
  const divisionsPromoted = promoteStartsWith(divisions, trimmed, (r) => r.name, "tokenwise");
  const centersPromoted = promoteStartsWith(centers, trimmed, (r) => r.name, "tokenwise");
  // #824 — promote prefix-matching family labels to the front (same tokenwise
  // lead rule as the named entities). Empty when the Method pages flag is off.
  const methodsPromoted = promoteStartsWith(
    methods,
    trimmed,
    (r) => r.familyLabel,
    "tokenwise",
  );
  // #878 — promote prefix-matching descriptor names to the front (label mode:
  // descriptor names are single research phrases, not multi-token org names).
  // Empty when the flag is off.
  const conceptsPromoted = promoteStartsWith(concepts, trimmed, (r) => r.name);

  const sources: RankingSources = {
    person: peopleSorted,
    topic: topicsPromoted,
    subtopic: subtopicsPromoted,
    department: departmentsPromoted,
    division: divisionsPromoted,
    center: centersPromoted,
    // #824 — only populated when the flag is on; an empty array yields no
    // `"method"` plausibility hit and no ordering slot.
    method: methodsPromoted.map((m) => ({ familyLabel: m.familyLabel })),
    // #878 — only populated when the flag is on; an empty array yields no
    // `"concept"` plausibility hit and no ordering slot.
    concept: conceptsPromoted.map((c) => ({ name: c.name })),
  };

  const shape = classifyQueryShape(trimmed);
  const hits = plausibilityHits(trimmed, sources);
  const order = chooseKindOrder(shape, hits);

  // Centers in the data layer can carry centerType "institute"; the kind
  // resolver doesn't distinguish them. Merge "institute" rows into the
  // "center" bucket here so cap fill sees a single source.
  const rowsByKind: Partial<Record<EntityKind, unknown[]>> = {
    person: peopleSorted,
    topic: topicsPromoted,
    subtopic: subtopicsPromoted,
    department: departmentsPromoted,
    division: divisionsPromoted,
    center: centersPromoted,
    // #824 — the full candidate rows (with supercategory/familyId/count) so the
    // switch below can build the suggestion. Empty when the flag is off.
    method: methodsPromoted,
    // #878 — the full concept candidates (descriptorUi/name/confidence/
    // matchedForm) so the switch below can build the suggestion. Empty when off.
    concept: conceptsPromoted,
  };

  const filled = capFill<unknown>(order, rowsByKind);

  const out: EntitySuggestion[] = [];
  for (const { kind, rows } of filled) {
    switch (kind) {
      case "person":
        for (const p of rows as PersonRow[]) {
          const s = personToSuggestion(p);
          if (s) out.push(s);
        }
        break;
      case "topic":
        for (const t of rows as TopicRow[]) out.push(topicToSuggestion(t));
        break;
      case "subtopic":
        for (const s of rows as SubtopicRow[]) out.push(subtopicToSuggestion(s));
        break;
      case "department":
        for (const d of rows as DeptRow[]) out.push(deptToSuggestion(d));
        break;
      case "division":
        for (const d of rows as DivisionRow[]) {
          const s = divisionToSuggestion(d);
          if (s) out.push(s);
        }
        break;
      case "center":
      case "institute":
        for (const c of rows as CenterRow[]) out.push(centerToSuggestion(c));
        break;
      case "method":
        // #824 — only reachable when the flag-gated source produced rows.
        for (const m of rows as MethodRow[]) out.push(familyToSuggestion(m));
        break;
      case "concept":
        // #878 — only reachable when the flag-gated source produced rows.
        for (const c of rows as ConceptRow[]) out.push(conceptToSuggestion(c));
        break;
    }
  }

  // #878 — dedup a concept row against a same-named curated topic/subtopic: the
  // curated taxonomy is the preferred destination, so when a resolved descriptor
  // shares a title with a topic/subtopic already in the list, drop the concept
  // row. Short-circuits when there are no concept candidates (flag off or no
  // match) so the flag-off path is unchanged. Runs after cap-fill — at most one
  // concept row per query, so a dropped row does not reclaim budget.
  if (concepts.length === 0) return out;
  const curatedTitles = new Set(
    out
      .filter((s) => s.kind === "topic" || s.kind === "subtopic")
      .map((s) => s.title.toLowerCase()),
  );
  return out.filter(
    (s) => s.kind !== "concept" || !curatedTitles.has(s.title.toLowerCase()),
  );
}
