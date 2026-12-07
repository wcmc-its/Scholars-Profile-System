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
import { headshotUrl } from "@/lib/headshot";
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
  MESH_ADMIT_WEIGHT,
  MESH_ATTRIBUTION_WEIGHT,
  MESH_ESCALATION_THRESHOLD,
  MESH_MIN_MATCHED_FORM_LEN,
  PEOPLE_ABSTRACTS_BOOST,
  PEOPLE_METHOD_CONTEXT_BOOST,
  PEOPLE_TOPIC_METHOD_CONTEXT_BOOST,
  PEOPLE_DEPT_LEADERSHIP_CHAIR_WEIGHT,
  PEOPLE_DEPT_LEADERSHIP_CHIEF_WEIGHT,
  PEOPLE_FULL_TIME_FACULTY_PERSON_TYPE,
  PEOPLE_HIGH_EVIDENCE_FIELD_BOOSTS,
  PEOPLE_METHOD_FAMILY_TAG_WEIGHT,
  PEOPLE_INDEX,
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
  CONCEPT_CONCENTRATION_MIN_PUBS,
  concentrationScore,
  FUNDING_INDEX,
  PEOPLE_RESTRUCTURED_MSM,
  PEOPLE_TOPIC_ABSTRACTS_BOOST,
  PEOPLE_TOPIC_HIGH_EVIDENCE_FIELD_BOOSTS,
  PUBLICATION_FIELD_BOOSTS,
  PUBLICATIONS_INDEX,
  PUBLICATIONS_RESTRUCTURED_MSM,
  searchClient,
  type MeshMatchTier,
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
  resolvePeopleConceptGrantAxis,
  resolvePeopleConceptPrecount,
  resolvePeopleMethodFamilyBoost,
  resolvePeopleMethodToolsWeight,
  resolvePeopleMethodToolsPhrase,
  resolveSearchPeopleTrialEvidence,
  resolveSearchPeopleTrialMeshWeight,
  resolvePeopleMethodFamilyTier,
  resolvePeopleMethodContextBoost,
  resolvePubFacetSplit,
  resolvePubRecencyMode,
  resolvePublicationDepartmentFilter,
  resolvePeopleTopicPhraseBoost,
  resolveAreaBoostWeights,
  resolveConceptConcentrationAlpha,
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
  resolveSearchPubInstitutionFacet,
  resolveSearchPubsTranslationalStageFacet,
  resolveSearchPeoplePubCountDampen,
  type PeoplePubCountDampenMode,
  resolveFundingConceptGrants,
  type PubRecencyMode,
  type Scope,
} from "@/lib/api/search-flags";
import { investigatorGrantMatchCounts } from "@/lib/api/search-funding";
import { collapseResearchTypeChildren, parseResearchTypeValue } from "@/lib/research-type";
import {
  TRANSLATIONAL_STAGES,
  isTranslationalStage,
  type TranslationalStage,
} from "@/lib/translational-stage";
import { clinicalMeshMatch, type ClinicalAnchor } from "@/lib/clinical-mesh-anchors";
import {
  selectEvidence,
  selectEvidenceLines,
  refineExemplarTools,
  clinicalExactMatch,
  clinicalExpertiseMatch,
  AREAS_CAP,
  type ResultEvidence,
  type SelectEvidenceInput,
} from "@/lib/api/result-evidence";
// Issue #309 / SPEC §6.1.2 — the classifier's shape enum (cwid / name / …),
// distinct from the OS-body `PeopleQueryShape` telemetry label below. Aliased
// to keep both names unambiguous within this module.
import type { PeopleQueryShape as PeopleQueryClassification } from "@/lib/api/people-query-shape";
import { searchHref } from "@/lib/search/query-url";
import {
  buildTypoFuzzyClause,
  TYPO_FUZZY_PARAMS,
  typoFallbackFields,
  type TypoFallbackMode,
  withTypoFallback,
} from "@/lib/api/search-typo-fallback";
import { PUBLIC_DEPARTMENT_WHERE, PUBLIC_DIVISION_WHERE } from "@/lib/non-academic-units";

const PAGE_SIZE = 20;

// #1952 — named-query tags on the two arms of the concept-escalation `should`.
// Read back from each hit's `matched_queries` so the reason gate can tell a
// lexical hit from a mesh-only admit. Exported for the tests that assert the
// emitted query shape.
export const LEXICAL_ADMIT_CLAUSE = "lexicalAdmit";
export const MESH_ADMIT_CLAUSE = "meshAdmit";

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

export const PI_MIN_FLOOR = 2;
export const PI_MIN_CEILING = 30;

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
function demoteScoringClause(opts: {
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

export type SearchPeopleOpts = Omit<Parameters<typeof searchPeopleCore>[0], "typoFuzzy">;

async function searchPeopleCore(opts: {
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
}): Promise<PeopleSearchResult> {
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
    opts.genericDemote === true &&
    !!opts.contentQuery &&
    opts.contentQuery !== trimmed;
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
  const reasonFromDoc =
    opts.reasonFromDoc === true && resolvedConceptUi.length > 0;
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
  const applyNameTemplate =
    relevanceMode === "v3" && opts.shape === "name" && trimmed.length > 0;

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
      return {
        hits: [],
        total: 0,
        page,
        pageSize: effectivePageSize,
        queryShape,
        // No OpenSearch call ran, so the attribution boost was never evaluated.
        attributionBoostFired: null,
        facets: {
          deptDivs: [],
          personTypes: [],
          activity: { hasGrants: 0, recentPub: 0 },
          pi: { none: 0, any: 0, active: 0, multi: 0 },
          isClinical: { true: 0, false: 0 },
          professorialRank: [],
          earlyStageInvestigator: { true: 0, false: 0 },
          institutions: [],
          researchTypes: [],
        },
      };
    }
    topicCwidFilter = topicCwids;
  }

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
  //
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
  const conceptUiClause = (uis: string[]): Record<string, unknown> =>
    trialEvidenceOn
      ? {
          bool: {
            should: [{ terms: { publicationMeshUi: uis } }, { terms: { trialMeshUi: uis } }],
            minimum_should_match: 1,
          },
        }
      : { terms: { publicationMeshUi: uis } };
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
  const queryBranch: Record<string, unknown> = opts.typoFuzzy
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

  // #921 — concept-scope grant axis. When ON (dark by default), collect the
  // cwids of WCM investigators funded on the resolved concept so the People set
  // / facets / count can union them with the publication-tagged scholars below.
  // Flag-off (or non-concept scope / no descriptors) → no Funding round-trip and
  // an empty set, so the query bodies stay byte-identical to today.
  const grantAxisOn =
    opts.scope === "concept" &&
    meshDescendantUis.length > 0 &&
    resolvePeopleConceptGrantAxis();
  const grantMatchedCwids = grantAxisOn
    ? await collectGrantMatchedCwids(meshDescendantUis)
    : [];
  const grantAxisActive = grantMatchedCwids.length > 0;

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

  // Build named filter clauses so we can rebuild per-facet aggregations that
  // EXCLUDE the facet's own selection (mockup behaviour: ticking
  // "Full-time faculty" should not collapse the Person-type list to just
  // that one bucket — the other type rows still need accurate counts).
  const deptDivClause = filters.deptDiv && filters.deptDiv.length > 0
    ? { terms: { deptDivKey: filters.deptDiv } }
    : null;
  const personTypeClause = filters.personType && filters.personType.length > 0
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
    clinicalRankFacetsOn && filters.isClinical === true
      ? { term: { isClinical: true } }
      : null;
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
  const sparseClause = applySparseFilter ? { term: { isComplete: true } } : null;
  const topicClause = topicCwidFilter && topicCwidFilter.length > 0
    ? { terms: { cwid: topicCwidFilter } }
    : null;

  // Issue #233 — PI facet clause. Single-select; `pi=multi` carries an
  // additional `piMin` threshold clamped to [PI_MIN_FLOOR, PI_MIN_CEILING].
  // Out-of-range `piMin` values are clamped silently so saved bookmarks with
  // stale values still return the highest-defined bucket rather than empty.
  const piMode: PiFilter | undefined = filters.pi;
  const piMin = Math.min(
    PI_MIN_CEILING,
    Math.max(PI_MIN_FLOOR, filters.piMin ?? PI_MIN_FLOOR),
  );
  const piClauseFor = (mode: PiFilter, threshold: number): Record<string, unknown> => {
    if (mode === "any") return { term: { piRoleEver: true } };
    if (mode === "active") return { range: { activePiGrantCount: { gte: 1 } } };
    return { range: { activePiGrantCount: { gte: threshold } } };
  };
  const piClause = piMode ? piClauseFor(piMode, piMin) : null;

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
                conceptUiClause(meshDescendantUis),
                { terms: { cwid: grantMatchedCwids } },
              ],
              minimum_should_match: 1,
            },
          }
        : conceptUiClause(meshDescendantUis),
    );
  }

  // Issue #726 — match-type tier (set by the caller from the resolved
  // descriptor's confidence + curated-anchor count). Drives the graduated
  // attribution weight below and the concept-admission boost. Defaults to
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
  // above (the #718 result-SET gate), so every surviving doc carries the tag.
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

  // The escalate-on-sparse mutation, factored out so the flag-on pre-count path
  // and the flag-off reorder path apply the IDENTICAL admission. applyTopic-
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
  // order check is the gate). `must`, the facet aggs, and the count-only body all
  // reference queryBranch, so this single mutation is reflected in every body
  // that carries the topic clause — the count-only badge and the full search
  // share the admitted set however the gate was sourced.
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
  let conceptEscalated = false;
  const applyConceptEscalation = () => {
    const topicBool = (
      queryBranch as { bool: { must: Record<string, unknown>[] } }
    ).bool;
    conceptEscalated = true;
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
  };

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
  const exactWordNarrowing =
    applyTopicTemplate && opts.scope === "exact" && trimmed.length > 0;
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
  if (exactWordNarrowing) {
    const topicBool = (
      queryBranch as { bool: { must: Record<string, unknown>[] } }
    ).bool;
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

  // B2 — SEARCH_PEOPLE_CONCEPT_PRECOUNT (#1414 default OFF = the reorder; `=on`
  // opts into the dedicated pre-count path).
  const conceptPrecount = resolvePeopleConceptPrecount();

  // Flag-ON (`=on`): a dedicated size:0 pre-count of the LEXICAL predicate
  // gates the escalation up front, so the count/full bodies built below
  // dispatch once (already escalated when sparse). Mutating AFTER the pre-count
  // request was dispatched keeps that count lexical. Flag-OFF (default): skip the
  // dedicated pre-count — the reordered count-only and full paths below read
  // the main search's own total (already track_total_hits) and re-run escalated
  // only on sparse, dropping this hop on the common non-sparse case (the win).
  if (meshConceptEligible && conceptPrecount) {
    const preCount = await searchClient().search({
      index: PEOPLE_INDEX,
      body: {
        size: 0,
        track_total_hits: true,
        query: { bool: { must, filter: queryFilter } },
      } as object,
    });
    const lexicalTotal =
      (preCount.body as unknown as { hits: { total: { value: number } } })
        .hits.total.value;
    if (lexicalTotal < MESH_ESCALATION_THRESHOLD) applyConceptEscalation();
  }

  // Perf — count-only fast path (inactive tab). `hits.total.value` reflects
  // the query predicate (must + always-on filters); scoring, post_filter,
  // aggs, and highlight don't change it, so a bare size:0 query returns the
  // same total the full search would, far cheaper. Returns the same empty
  // shape as the no-topic short-circuit above.
  if (opts.countOnly) {
    const runCount = async () =>
      (
        (
          await searchClient().search({
            index: PEOPLE_INDEX,
            body: {
              size: 0,
              track_total_hits: true,
              query: { bool: { must, filter: queryFilter } },
            } as object,
          })
        ).body as unknown as { hits: { total: { value: number } } }
      ).hits.total.value;
    let total = await runCount();
    // Flag-OFF reorder: no up-front pre-count mutated the predicate, so the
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
      applyConceptEscalation();
      total = await runCount();
    }
    return {
      hits: [],
      total,
      page,
      pageSize: effectivePageSize,
      queryShape,
      attributionBoostFired: null,
      facets: {
        deptDivs: [],
        personTypes: [],
        activity: { hasGrants: 0, recentPub: 0 },
        pi: { none: 0, any: 0, active: 0, multi: 0 },
        isClinical: { true: 0, false: 0 },
        professorialRank: [],
        earlyStageInvestigator: { true: 0, false: 0 },
        institutions: [],
        researchTypes: [],
      },
    };
  }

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
  const aggs: Record<string, unknown> = {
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
          filter: [
            ...filtersExcept("activity"),
            { term: { hasActiveGrants: true } },
          ],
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
    ...(opts.includeAttributionTelemetry &&
    applyTopicTemplate &&
    meshDescendantUis.length > 0
      ? {
          attributionMatch: {
            filter: {
              bool: {
                // #1411 — `must` (and the re-listed `queryFilter`) are inherited from the
                // main-query scope this filter-agg runs in; only the descendant-UI
                // predicate narrows the count. `queryFilter` is left in place (cheap,
                // redundant) to keep this a pure `must`-removal.
                filter: [
                  ...queryFilter,
                  { terms: { publicationMeshUi: meshDescendantUis } },
                ],
              },
            },
          },
        }
      : {}),
  };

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
        filter: conceptUiClause(meshDescendantUis),
        // Issue #726 — graduate the former flat ×1.5 by match-type trust
        // (exact 1.5 / anchored-entry 1.3 / entry 1.15). Always-on when a
        // descriptor resolved, independent of the escalation gate above.
        weight: MESH_ATTRIBUTION_WEIGHT[meshTier],
      });
      // Clinical research: a PI trial tagged in the concept earns its own multiplier on top
      // (SEARCH_PEOPLE_TRIAL_MESH_WEIGHT; 1 ⇒ nothing pushed, body unchanged).
      const trialMeshWeight = trialEvidenceOn ? resolveSearchPeopleTrialMeshWeight() : 1;
      if (trialMeshWeight > 1) {
        scoreFunctions.push({ filter: { terms: { trialMeshUi: meshDescendantUis } }, weight: trialMeshWeight });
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
    applyNameTemplate ||
    applyDeptTemplate ||
    applyHybridTemplate ||
    applyTopicTemplate;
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
  const prominenceFunctions: Record<string, unknown>[] = applyProminence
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
                  terms: { personType: [PEOPLE_FULL_TIME_FACULTY_PERSON_TYPE, "part_time_faculty"] },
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
    applyDeptTemplate &&
    (opts.deptLeadershipBoost ?? false) &&
    trimmed.length > 0;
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

  const baseQuery = { bool: { must, filter: queryFilter } };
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
  const scoringQuery = applyProminence
    ? {
        function_score: {
          query: innerScoringQuery,
          functions: prominenceFunctions,
          score_mode: "sum",
          boost_mode: "multiply",
        },
      }
    : innerScoringQuery;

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

  const body = {
    from: page * effectivePageSize,
    size: effectivePageSize,
    // Perf — return only the scalars the People hit mapper reads (verified
    // against the `Hit._source` type + the mapper below). Without this,
    // OpenSearch ships the entire `_source` per hit (incl. concatenated
    // abstracts) only to be discarded. Highlight fragments arrive on
    // `hit.highlight`, independent of `_source`, so they are unaffected.
    _source: [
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
    ],
    // OpenSearch's default cap of 10000 short-circuits the total counter
    // and would make the subhead read "10,000 publications" even when
    // there are 90k. Costs more on truly broad queries but the people
    // index is small (~9k docs) so the impact is negligible.
    track_total_hits: true,
    // Issue #310 — `scoringQuery` is the plain bool for every shape except the
    // v3 topic template, which wraps it in the multiplicative function_score.
    // Aggregations keep using the un-scored `must` (counts don't need scoring).
    query: scoringQuery,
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
                  fields: applyTopicTemplate
                    ? peopleTopicFields()
                    : peopleDefaultFields(),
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
    ...(userAxisFilters.length > 0
      ? { post_filter: { bool: { filter: userAxisFilters } } }
      : {}),
    ...(sortClause.length > 0 ? { sort: sortClause } : {}),
    // Spine fan-out breaker — `skipFacetAggs` (default off) gates the facet aggs OFF
    // for callers that discard them (the sponsor-match spine). When off, `{ aggs }`
    // spreads the SAME `aggs` key at this exact position, so the serialized /search
    // body is byte-identical to today; when on, `aggs` is absent and OpenSearch runs
    // none of the nine People-index facet aggregations (the accumulated per-request
    // heap the spine's burst tripped the parent breaker on).
    ...(opts.skipFacetAggs ? {} : { aggs }),
    highlight: {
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
    },
  };

  let resp = await searchClient().search({ index: PEOPLE_INDEX, body: body as object });

  // Flag-OFF reorder: the dispatch above ran the LEXICAL query (no up-front
  // pre-count mutated it). Read its own total — the body is track_total_hits —
  // and, only when eligible and sparse, escalate the SHARED query objects
  // (`body.query` resolves through `must` to `queryBranch`) and re-run the full
  // search escalated. Non-sparse is the common case and stops at one dispatch
  // (the win: the dedicated pre-count hop is gone); the rare sparse path pays a
  // second full search with aggs + hydration. Flag-ON already escalated up
  // front when sparse, so this never fires and the single dispatch stands.
  if (meshConceptEligible && !conceptPrecount) {
    const lexicalTotal =
      (resp.body as unknown as { hits: { total: { value: number } } }).hits.total
        .value;
    if (lexicalTotal < MESH_ESCALATION_THRESHOLD) {
      applyConceptEscalation();
      resp = await searchClient().search({ index: PEOPLE_INDEX, body: body as object });
    }
  }

  type Hit = {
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
  const r = resp.body as unknown as {
    hits: { hits: Hit[]; total: { value: number } };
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

  // Issue #310 / SPEC §9 — null unless the caller opted into telemetry
  // (#1414(a) `includeAttributionTelemetry`) AND the topic template ran against
  // a resolved descriptor; otherwise true iff at least one scored doc carried a
  // descendant UI (the agg counts the function_score's attribution scope).
  const attributionBoostFired =
    opts.includeAttributionTelemetry &&
    applyTopicTemplate &&
    meshDescendantUis.length > 0
      ? (r.aggregations?.attributionMatch?.doc_count ?? 0) > 0
      : null;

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
  // `provenanceUis`, not the boost set: only these UIs can ever be named, so resolving
  // labels for a cluster union would be wasted lookups. Output-identical either way —
  // `computeMatchProvenance` reads the map only for UIs it already matched — so this is
  // a cost choice with no test that can distinguish it.
  const provenanceLabels = provenanceOn
    ? await descriptorLabelsForUis(provenanceUis)
    : new Map<string, string>();
  const provenanceParent = opts.meshDescriptorName ?? "";

  // PLAN R4 — per-scholar "why this match" reason. When a concept resolved, ONE
  // aggregation on the publications index gives, per page cwid, the distinct
  // pmid count of the scholar's pubs tagged with the resolved descriptor set
  // (`tagged`) and matching the literal query in title/abstract (`mention`),
  // both exact via `cardinality` — distinct by construction, so neither can
  // exceed the scholar's total. No reindex. Skipped on the count-only badge path
  // (returned above) and under `exact` scope (empty `meshDescendantUis`).
  // `taggedLatest` / `mentionLatest` (#2094 instrumentation) — the MOST RECENT
  // publication year among exactly the pubs each count counted, from a `max` sub-agg
  // that rides the SAME aggregation (no extra round-trip). OPTIONAL on purpose:
  // absent means UNKNOWN (the agg branch didn't run for that count, or no matching
  // pub carries a `year`), never 0 and never "this year". Payload only — nothing
  // reads it for ranking.
  const reasonCounts = new Map<
    string,
    {
      tagged: number;
      mention: number;
      taggedLatest?: number;
      mentionLatest?: number;
      /** Two-concept: the scholar's count under the SECONDARY descriptor (doc path only). */
      taggedSecondary?: number;
    }
  >();
  // Issue #967 / rep-papers disclosure — representative pubs per cwid, keyed by
  // which reason branch they belong to (tagged vs mention), up to 3 each.
  // Populated only under `representativePub`; empty otherwise.
  const reasonReps = new Map<
    string,
    { tagged?: RepresentativePub[]; mention?: RepresentativePub[] }
  >();
  const pageCwids = r.hits.hits.map((h) => h._source.cwid);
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
  // #1952 — the label must not claim a concept match that `match=concept` rejects.
  // The set gate at :2157 filters on `publicationMeshUi`, which the ETL keeps only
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
  // gate at :2162-2173 is a `should` that also admits grant-matched cwids. Those
  // are not gated in here, so a grant-admitted scholar can lose a sub-threshold pub
  // label. That only ever under-claims, never over-claims.
  //
  // Gated at the READ, not the write, so `zeroTaggedCwids` below is still computed
  // from the ungated counts. Zeroing at the write would push gated-out cwids into
  // the mention fallback and fire a publications-index agg on searches that
  // previously issued none — breaking the invariant stated in the next comment —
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
  const isLexicalAdmit = (h: Hit) => {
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
      ? pageCwids
      : r.hits.hits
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
      : r.hits.hits
          .filter(
            (h) =>
              !isLexicalAdmit(h) &&
              (h._source.publicationMeshUi ?? []).some((ui) => conceptUiSet.has(ui)),
          )
          .map((h) => h._source.cwid),
  );
  type ReasonCounts = NonNullable<ReturnType<typeof reasonCounts.get>>;
  const countsFor = (cwid: string): (ReasonCounts & { withheldTagged?: number }) | undefined => {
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
    for (const h of r.hits.hits) {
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

  // #824 follow-up Phase 1 — the ResultEvidence redesign. Resolves the per-hit
  // method/topic/pub/concept signals and hands them to the one precedence
  // function (`selectEvidenceLines`) so priority lives in exactly one place.
  // Keyed `hl` (NOT a flattened highlight list)
  // is required so name vs affiliation can be told apart (handoff Edge G).
  const buildHitEvidenceInput = (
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
    const narrowerTerms =
      prov?.kind === "narrower" ? prov.descendantTerms : undefined;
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
    let concepts: { items: Array<{ label: string; ui: string | null }>; total: number } | null = null;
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
        ? { ...specialtyClinical, ...(expertiseMatches.length > 0 ? { expertise: expertiseMatches } : {}) }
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
    const clinicalOnTopicCount = clinical?.specialty ? clinicalOnTopicCounts?.[clinical.specialty] : undefined;
    const clinicalWithCount =
      clinical && clinicalOnTopicCount != null && clinicalOnTopicCount > 0 && meshTaggedPubCount != null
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

  // #1412 perf — ONE page-level funding agg replaces the per-card
  // `/api/scholar/[cwid]/grants` fan-out (worst exactly on a multi-grant-PI result
  // set — every card is grant-heavy). Only with a non-empty
  // query. `evidenceGrantQuery` mirrors the /grants route's `stripDeprioritized` input,
  // and the minimal MeshResolution mirrors what the card passed to /grants — so the
  // eager count matches the records the card later fetches on expand.
  const evidenceGrantQuery = opts.contentQuery?.trim() || trimmed;
  const grantMatchByCwid =
    evidenceGrantQuery.length > 0 && r.hits.hits.length > 0
      ? await investigatorGrantMatchCounts({
          q: evidenceGrantQuery,
          cwids: r.hits.hits.map((h) => h._source.cwid),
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
    facets: {
      deptDivs: (r.aggregations?.deptDivs?.keys.buckets ?? [])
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
      personTypes: (r.aggregations?.personTypes?.keys.buckets ?? []).map((b) => ({
        value: b.key,
        count: b.doc_count,
      })),
      activity: {
        hasGrants: r.aggregations?.activityHasGrants?.doc_count ?? 0,
        recentPub: r.aggregations?.activityRecentPub?.doc_count ?? 0,
      },
      pi: {
        none: r.aggregations?.piNone?.doc_count ?? 0,
        any: r.aggregations?.piAny?.doc_count ?? 0,
        active: r.aggregations?.piActive?.doc_count ?? 0,
        multi: r.aggregations?.piMulti?.doc_count ?? 0,
      },
      // #2300 — `0`/`0` (never omitted) while SEARCH_PEOPLE_CLINICAL_RANK_FACETS
      // is off / pre-reindex (the aggs are absent from `r.aggregations` in
      // that case, so both `?? 0` fall through).
      isClinical: {
        true: r.aggregations?.isClinicalTrue?.doc_count ?? 0,
        false: r.aggregations?.isClinicalFalse?.doc_count ?? 0,
      },
      professorialRank: (r.aggregations?.professorialRanks?.keys.buckets ?? []).map((b) => ({
        value: b.key,
        count: b.doc_count,
      })),
      // #2306 — same absent-agg → `0`/`0` fallback while SEARCH_PEOPLE_ESI_FACET
      // is off / pre-reindex.
      earlyStageInvestigator: {
        true: r.aggregations?.earlyStageInvestigatorTrue?.doc_count ?? 0,
        false: r.aggregations?.earlyStageInvestigatorFalse?.doc_count ?? 0,
      },
      // Institution facet — `[]` (never omitted) while
      // SEARCH_PEOPLE_INSTITUTION_FACET is off / pre-reindex (agg absent).
      institutions: (r.aggregations?.institutions?.keys.buckets ?? []).map((b) => ({
        value: b.key,
        count: b.doc_count,
      })),
      researchTypes: (r.aggregations?.researchTypes?.keys.buckets ?? []).map((b) => ({
        value: b.key,
        count: b.doc_count,
        ...(b.physician && b.other
          ? { physician: b.physician.doc_count, other: b.other.doc_count }
          : {}),
      })),
    },
  };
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
