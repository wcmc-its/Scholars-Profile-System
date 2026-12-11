/**
 * Self-edit v1 #356 Phase 4b — single-doc builders for the OpenSearch index.
 *
 * Owns the People + Publications document shapes and the Prisma `where` /
 * `select` / `include` constants those shapes depend on. Both the batch
 * indexer (`etl/search-index/index.ts`) and the fast-path
 * (`lib/edit/search-suppression.ts`, arriving in C5) consume these — so a
 * one-doc fast-path re-index is byte-identical to a nightly rebuild of that
 * doc.
 *
 * - The Prisma fetch shape MUST come from the exported constants. A bespoke
 *   `include` / `select` in either caller silently diverges the produced
 *   doc; the builders accept only `Prisma.*GetPayload<{ ... typeof <const> }>`
 *   rows, so include-drift fails to typecheck rather than running.
 * - This module has no `main()` and no module-init side effect — safe to
 *   import from `lib/` and exercise under vitest without hitting the
 *   `if (!process.env.VITEST)` guard in the indexer.
 *
 * Phase 4b C2 (this commit) is **pure relocation** — every helper, weight,
 * constant, and builder is moved verbatim from `etl/search-index/index.ts`.
 * No suppression filtering yet (added in C3 / C4).
 */
import type { Prisma, PrismaClient } from "@/lib/generated/prisma/client";

import {
  isAuthorHidden,
  isPublicationDark,
  loadAllGrantSuppressions,
  loadEntitySuppressions,
  type PublicationSuppressions,
} from "@/lib/api/manual-layer";
import { countGrantProjects, profileFundingRows } from "@/lib/grants/project-count";
// Issue #824 §4c — the public method-family rollup is gated through the SAME
// #800/#801 overlay every public Method surface uses. `isFamilyPubliclyVisible`
// is a pure predicate (no DB / no module side effect), and `methods-overlay`
// only imports `lib/db` + `methods-lens-flags` — neither imports this module —
// so the value import introduces no import cycle. `FamilyOverlayGate` is a
// type-only import.
import { isFamilyPubliclyVisible } from "@/lib/api/methods-overlay";
import type { FamilyOverlayGate } from "@/lib/api/methods-overlay";
import { isFundingActive } from "@/lib/api/search-funding";
// #2300 — reused UNCHANGED for the `esiEligible` ("Early Stage Investigator")
// people-doc field; see `loadEsiEligibilityByCwid` below.
import { deriveGrantSignals } from "@/lib/api/match-researchers";
// `lib/funding-roles.ts` is deliberately import-free — safe here, unlike
// `lib/api/data-quality.ts`, which re-exports the same PI_ROLES but constructs Prisma.
import { isPiRole } from "@/lib/funding-roles";
import { hasFundingPiChip } from "@/lib/funding-projection";
import { extractMeshDescriptorUis } from "@/lib/mesh-descriptor-uis";
import type { TrialEvidence } from "@/lib/search-trial-evidence";

/** Tool names indexed per person (`methodTools`), the ones in the most papers. */
const METHOD_TOOLS_INDEXED = 30;
import { buildClinicalAnchors, loadSpecialtyAnchorMap } from "@/lib/clinical-mesh-anchors";
import {
  buildMeshAncestorIndex,
  ancestorUisFor,
  treeNumberPrefixes,
  type MeshAncestorIndex,
} from "@/lib/mesh-tree-ancestors";
import { extractLastNameSort } from "@/lib/name-sort";
import { isCenterMembershipActive } from "@/lib/api/centers";
import { isTrainingOnlyGrant } from "@/lib/grants/training-exclusions";
import { NEVER_DISPLAY_TYPES } from "@/lib/publication-types";
import { publicRoleWhere } from "@/lib/eligibility";
import { researchTypesFrom } from "@/lib/research-type";
import { displayStage } from "@/lib/translational-stage";
import { isPhysicianFrom } from "@/lib/medical-degree";
import {
  DEPARTMENT_CHAIR_ROLE_KEY,
  DEPARTMENT_DIRECTOR_ROLE_KEY,
  DIVISION_CHIEF_ROLE_KEY,
} from "@/lib/org-unit-roles";
import { NON_ACADEMIC_DEPT_NAMES } from "@/lib/non-academic-units";

// ---------------------------------------------------------------------------
// Authorship weights — publications-doc index-time term repetition.
// ---------------------------------------------------------------------------

export const AUTHORSHIP_WEIGHTS = {
  firstOrLast: 10,
  secondOrPenultimate: 4,
  middle: 1,
} as const;

export type AuthorshipKind = keyof typeof AUTHORSHIP_WEIGHTS;

export function classifyAuthorship(a: {
  isFirst: boolean;
  isLast: boolean;
  isPenultimate: boolean;
}): AuthorshipKind {
  if (a.isFirst || a.isLast) return "firstOrLast";
  if (a.isPenultimate) return "secondOrPenultimate";
  return "middle";
}

/** A WCM author's role on ONE paper, as the person would state it on a CV.
 *
 *  `sole` is its own value rather than "first", because sole authorship is the strongest possible
 *  authorship signal and collapsing it into either end throws that away. The Publications facet's
 *  paper-level union has always counted a sole author as BOTH first and senior (promotion-committee
 *  convention); this keeps that behavior by mapping `sole` back to both, from one classifier, so the
 *  per-person field and the facet cannot come to disagree.
 *
 *  The source is `PublicationAuthor.isFirst/isLast/totalAuthors` — already in Aurora, already
 *  written by the ReCiter ETL from `analysis_summary_author.authorPosition`. Nothing is imported for
 *  this; it was simply never carried onto the search document. */
export type AuthorRole = "sole" | "first" | "last" | "middle";

export function authorRole(a: {
  isFirst: boolean;
  isLast: boolean;
  totalAuthors: number;
}): AuthorRole {
  if (a.totalAuthors === 1) return "sole";
  if (a.isFirst) return "first";
  if (a.isLast) return "last";
  return "middle";
}

// ---------------------------------------------------------------------------
// Pure helpers — MeSH extraction.
// ---------------------------------------------------------------------------

/**
 * Normalize the `Publication.meshTerms` JSON column into a flat list of
 * descriptor labels suitable for indexing.
 *
 * The column has historically held two shapes: bare strings (older rows)
 * and `{ ui, label }` objects emitted by the current MeSH descriptor ETL.
 * Earlier indexer code filtered to `typeof x === "string"`, which silently
 * dropped every object-shaped term — leaving every doc with an empty
 * `meshTerms` field in OpenSearch and breaking the #259 §1.6 OR-of-evidence
 * concept query (every `match_phrase: meshTerms` returned 0).
 *
 * Accepts both shapes so a partial migration on the source side doesn't
 * silently lose terms. Non-string `label` values, empty strings, and
 * malformed rows are dropped.
 */
export function extractMeshLabels(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === "string") {
      if (item.length > 0) out.push(item);
    } else if (item && typeof item === "object" && "label" in item) {
      const label = (item as { label: unknown }).label;
      if (typeof label === "string" && label.length > 0) out.push(label);
    }
  }
  return out;
}

// `extractMeshDescriptorUis` — the shared MeSH-UI choke point — now lives in
// its own dependency-free module (`@/lib/mesh-descriptor-uis`) so the funding
// ETL projection can reuse it without importing this file (which pulls in
// search-runtime deps). Re-exported here so existing `@/lib/search-index-docs`
// importers and the snapshot test keep resolving it unchanged.
export { extractMeshDescriptorUis };

/**
 * Like {@link extractMeshLabels} but keeps the descriptor `ui` paired with each
 * label, for the people-doc `topMeshTerms` rollup whose chips deep-link to a
 * scholar's pubs pre-filtered by `?mesh=<ui>`. Selects labels by the SAME rule
 * as `extractMeshLabels` (so `.map(p => p.label)` is identical), and carries the
 * `{ ui, label }` object shape from `lib/api/profile.ts`'s `normalizeMeshTerms`.
 * `ui` is null for a bare-string row or an object missing a valid `ui`.
 */
export function extractMeshTermPairs(raw: unknown): Array<{ ui: string | null; label: string }> {
  if (!Array.isArray(raw)) return [];
  const out: Array<{ ui: string | null; label: string }> = [];
  for (const item of raw) {
    if (typeof item === "string") {
      if (item.length > 0) out.push({ ui: null, label: item });
    } else if (item && typeof item === "object" && "label" in item) {
      const label = (item as { label: unknown }).label;
      if (typeof label === "string" && label.length > 0) {
        const uiRaw = (item as { ui?: unknown }).ui;
        const ui = typeof uiRaw === "string" && uiRaw.length > 0 ? uiRaw : null;
        out.push({ ui, label });
      }
    }
  }
  return out;
}

/** Cap on the people-doc `topMeshTerms` rollup (CONTRACT A — top 8 descriptors). */
export const TOP_MESH_TERMS_LIMIT = 8;

/**
 * D-exact (search reason-from-doc) — the MeSH ancestor context `buildPeopleDoc`
 * needs to precompute `meshSubtreeCounts`. Carries the tree-number→UI ancestor
 * index PLUS each descriptor's own tree numbers (so a pub's tagged descriptor can
 * be expanded to its ancestor concepts). Loaded ONCE per index build by the ETL
 * (mirroring the `gate` load) and passed to every `buildPeopleDoc`. When OMITTED,
 * the builder never touches it and emits no `meshSubtreeCounts` field — so the
 * produced doc is byte-identical to today for any caller that doesn't pass it.
 */
export type MeshAncestorContext = {
  index: MeshAncestorIndex;
  treeNumbersByUi: Map<string, string[]>;
  /** #1836 — curated specialty→disease-anchor descriptor map (anchorKey →
   *  UI[]; #2106/#2107 allow more than one UI per specialty), loaded from
   *  `etl/clinical-mesh/specialty-anchors.csv` alongside the tree numbers so
   *  every `buildPeopleDoc` can emit the clinical anchor fields. */
  specialtyAnchors: Map<string, string[]>;
};

/**
 * Load the {@link MeshAncestorContext} from `mesh_descriptor.tree_numbers` — the
 * SAME column `lib/api/search-taxonomy.ts` reads for the downward descendant walk.
 * One whole-table read per index build; the people index has ~9k docs but only
 * ~30k descriptors, so this is loaded once and shared across every `buildPeopleDoc`.
 */
export async function loadMeshAncestorContext(
  client: Pick<PrismaClient, "meshDescriptor">,
): Promise<MeshAncestorContext> {
  const rows = await client.meshDescriptor.findMany({
    select: { descriptorUi: true, treeNumbers: true },
  });
  const treeNumbersByUi = new Map<string, string[]>();
  const indexRows: Array<{ ui: string; treeNumbers: string[] }> = [];
  for (const r of rows) {
    // `treeNumbers` is a JSON `string[]` column; defensively filter to strings
    // (same contract the resolver applies in search-taxonomy.ts).
    const tns = Array.isArray(r.treeNumbers)
      ? (r.treeNumbers as unknown[]).filter(
          (x): x is string => typeof x === "string" && x.length > 0,
        )
      : [];
    treeNumbersByUi.set(r.descriptorUi, tns);
    indexRows.push({ ui: r.descriptorUi, treeNumbers: tns });
  }
  return {
    index: buildMeshAncestorIndex(indexRows),
    treeNumbersByUi,
    specialtyAnchors: loadSpecialtyAnchorMap(),
  };
}

/**
 * #2113 — bulk-load `field_override(entityType='scholar', fieldName='overview')`
 * rows into a `cwid -> value` map, so `buildPeopleDoc` can apply the SAME
 * read-merge semantics as `getEffectiveOverview` (`lib/api/manual-layer.ts`)
 * without an N+1 `findUnique` per scholar across the whole corpus. An empty
 * string means the scholar deliberately cleared their bio (still a map entry
 * — distinct from "no override row at all"). Loaded ONCE per index build
 * (mirroring the `gate` / `meshAncestors` loads) and passed to every
 * `buildPeopleDoc`.
 *
 * `cwid`, when passed, scopes the query to one scholar — the shape the
 * single-scholar fast-path (`lib/edit/search-suppression.ts`) needs; that
 * caller already issues several other per-scholar sidecar queries per
 * `buildPeopleDoc` call, so one more narrow query here is consistent with
 * its existing cost, not a new N+1.
 */
export async function loadOverviewOverrides(
  client: Pick<PrismaClient, "fieldOverride">,
  cwid?: string,
): Promise<Map<string, string>> {
  const rows = await client.fieldOverride.findMany({
    where: {
      entityType: "scholar",
      fieldName: "overview",
      ...(cwid !== undefined ? { entityId: cwid } : {}),
    },
    select: { entityId: true, value: true },
  });
  const byCwid = new Map<string, string>();
  for (const r of rows) byCwid.set(r.entityId, r.value);
  return byCwid;
}

/** #2239 — what the profile Funding section hides, for `buildPeopleDoc`'s
 *  `grantCount` (see {@link loadFundingVisibility}). */
export type FundingVisibility = {
  /** Scholars whose `hideFunding` section override is set ("true"). */
  hideFundingCwids: ReadonlySet<string>;
  /** Active #160 grant suppressions, by grant `externalId`. */
  suppressedGrantIds: ReadonlySet<string>;
};

const NO_SUPPRESSED_GRANTS: ReadonlySet<string> = new Set();

/**
 * #2239 — load the funding-section visibility inputs the profile applies to its
 * Funding list (`lib/api/profile.ts` → `profileFundingRows`), so the people doc's
 * `grantCount` counts the same rows.
 *
 * Without `scope` (the nightly build): corpus-wide, one read each — the grant
 * suppression read is `loadAllGrantSuppressions`, batch-only by contract. With
 * `scope` (the single-scholar fast path): cwid- and id-scoped, via the
 * per-request `loadEntitySuppressions`.
 */
export async function loadFundingVisibility(
  client: Pick<PrismaClient, "fieldOverride" | "suppression">,
  scope?: { cwid: string; grantExternalIds: readonly string[] },
): Promise<FundingVisibility> {
  const [hideRows, suppressedGrantIds] = await Promise.all([
    client.fieldOverride.findMany({
      where: {
        entityType: "scholar",
        fieldName: "hideFunding",
        value: "true",
        ...(scope ? { entityId: scope.cwid } : {}),
      },
      select: { entityId: true },
    }),
    scope
      ? loadEntitySuppressions("grant", scope.grantExternalIds, client)
      : loadAllGrantSuppressions(client),
  ]);
  return {
    hideFundingCwids: new Set(hideRows.map((r) => r.entityId)),
    suppressedGrantIds,
  };
}

/**
 * #2300 — bulk-load `esiEligible` (labeled "Early Stage Investigator" in the
 * UI — see `lib/search.ts`'s mapping comment) into a `cwid -> boolean` map,
 * for the ETL to stamp onto every people doc via `buildPeopleDoc`'s
 * `esiEligibleByCwid` parameter. Reuses `deriveGrantSignals`
 * (`lib/api/match-researchers.ts`) UNCHANGED — this loader's only job is to
 * feed it the right rows.
 *
 * CRITICAL: this query is DELIBERATELY UNFILTERED on `grants` — no
 * `source: { not: "RePORTER" }` filter, unlike `buildPeopleDoc`'s `wcmGrants`
 * (which intentionally scopes hasActiveGrants / activePiGrantCount to
 * WCM-administered awards only). `deriveGrantSignals`'
 * ESI-forfeiture check needs a scholar's FULL grant history, including
 * prior-institution RePORTER-sourced records — a RePORTER-only major-PI award
 * still forfeits ESI eligibility. Feeding it the filtered relation would
 * silently mislabel those scholars as ESI-eligible. Mirrors the same
 * unfiltered read `matchaMeasuresFrom`'s grant-Matcha hydration already uses
 * (`lib/api/matcha-spine-run.ts`, `eligibilitySignals` branch).
 *
 * Scoped to `PEOPLE_INDEX_WHERE` — the same scholar set the ETL indexes —
 * so this is one bounded bulk read, not a whole-table scan.
 */
export async function loadEsiEligibilityByCwid(
  client: Pick<PrismaClient, "scholar">,
  // Scope to one scholar for the /edit single-doc fast-path reindex.
  cwid?: string,
): Promise<Map<string, boolean>> {
  const rows = await client.scholar.findMany({
    where: cwid ? { ...PEOPLE_INDEX_WHERE, cwid } : PEOPLE_INDEX_WHERE,
    select: {
      cwid: true,
      grants: { select: { endDate: true, role: true, mechanism: true } },
      educations: { select: { year: true, degree: true } },
    },
  });
  const now = new Date();
  const byCwid = new Map<string, boolean>();
  for (const s of rows) {
    byCwid.set(
      s.cwid,
      deriveGrantSignals({ grants: s.grants, educations: s.educations }, now).esiEligible,
    );
  }
  return byCwid;
}

/**
 * Reduce a per-label aggregate ({ count, ui }) map into the ordered
 * `topMeshTerms` array carried on the people doc: the scholar's most frequent
 * MeSH descriptors (each with its `ui`, for deep-linking) across their
 * accepted/visible publications.
 *
 * Counting semantics match `lib/api/profile.ts`'s `aggregateKeywords` rollup —
 * each label is counted once per distinct publication it appears on (the caller
 * dedupes within a pub before incrementing). Ordering is count DESC then label
 * ASC (locale-aware, same tiebreak as `aggregateKeywords`); the result is
 * truncated to `TOP_MESH_TERMS_LIMIT`. An empty map yields `[]`, which the
 * builder spreads as an OMIT (no field) — mirroring `publicationMeshUi`.
 *
 * Pure: same map → same array. Exported for unit testing without a DB.
 */
export function topMeshTermsFromCounts(
  counts: ReadonlyMap<string, { count: number; ui: string | null }>,
): Array<{ ui: string | null; label: string }> {
  return Array.from(counts.entries())
    .sort((a, b) => {
      if (b[1].count !== a[1].count) return b[1].count - a[1].count;
      return a[0].localeCompare(b[0]);
    })
    .slice(0, TOP_MESH_TERMS_LIMIT)
    .map(([label, agg]) => ({ ui: agg.ui, label }));
}

// ---------------------------------------------------------------------------
// Pure helpers — name slices for the OpenSearch completion suggester.
// ---------------------------------------------------------------------------

/**
 * Build trailing-token slices of a name so the OpenSearch completion
 * suggester resolves arbitrary middle-token prefixes. For "M. Cary Reid"
 * returns ["Cary Reid", "Reid"] — these get added as suggestion inputs
 * alongside the canonical full name, so typing "Cary" or "Reid" matches.
 *
 * Drops trailing generational suffixes ("Jr", "Sr", "II", "III", "IV") so
 * "Smith Jr" still surfaces a "Smith" slice. Empty for single-token names.
 */
export function trailingNameSlices(name: string): string[] {
  if (!name) return [];
  const raw = name.trim().split(/\s+/).filter(Boolean);
  if (raw.length <= 1) return [];
  const SUFFIXES = /^(Jr|Sr|I{1,3}|IV|V|VI{0,3}|Esq)\.?,?$/i;
  // Drop trailing suffix tokens so the "last name" slice anchors on the
  // surname, not "Jr".
  let end = raw.length;
  while (end > 1 && SUFFIXES.test(raw[end - 1])) end -= 1;
  const tokens = raw.slice(0, end);
  const slices: string[] = [];
  for (let i = 1; i < tokens.length; i++) {
    slices.push(tokens.slice(i).join(" "));
  }
  return slices;
}

// `extractLastNameSort` now lives in `@/lib/name-sort` (single source of truth,
// shared with the center roster sort); imported above and re-exported here so
// existing `from "@/lib/search-index-docs"` consumers keep working.
export { extractLastNameSort };

/**
 * Build a "first + last" slice that drops middle tokens, so users typing
 * "Ronald Crystal" find "Ronald G. Crystal". Returns null for names that
 * don't have at least one middle token, and for names whose first/last is
 * already the full name (avoid duplicating the canonical input).
 */
export function firstLastSlice(name: string): string | null {
  if (!name) return null;
  const raw = name.trim().split(/\s+/).filter(Boolean);
  if (raw.length < 3) return null;
  const SUFFIXES = /^(Jr|Sr|I{1,3}|IV|V|VI{0,3}|Esq)\.?,?$/i;
  let end = raw.length;
  while (end > 1 && SUFFIXES.test(raw[end - 1])) end -= 1;
  const tokens = raw.slice(0, end);
  if (tokens.length < 3) return null;
  return `${tokens[0]} ${tokens[tokens.length - 1]}`;
}

// ---------------------------------------------------------------------------
// Pure helpers — publication-doc enrichment (#259 topic IDs, #316 impact).
// ---------------------------------------------------------------------------

/**
 * Issue #259 §1.6 — derive the deduped `reciterParentTopicId` array for one
 * publication doc from its joined `publicationTopics` rows. The Prisma
 * `distinct: ["parentTopicId"]` clause is the primary dedupe at the query
 * layer; this is a belt-and-braces against any future relaxation. Returns
 * either `{ reciterParentTopicId: [...] }` to be spread into the doc, or
 * `{}` for pubs with zero topic rows so the field is omitted (not stored
 * as `[]`) — see the call site for the `_source`-distinguishability
 * rationale.
 *
 * Exported solely for unit testing.
 */
export function buildReciterParentTopicIdField(
  publicationTopics: ReadonlyArray<{ parentTopicId: string }>,
): { reciterParentTopicId: string[] } | Record<string, never> {
  const ids = Array.from(new Set(publicationTopics.map((pt) => pt.parentTopicId)));
  return ids.length > 0 ? { reciterParentTopicId: ids } : {};
}

/**
 * Issue #259 §1.8 (migrated through #316 PR-B-finalize) — derive the
 * `impactScore` (doc-level, sortable float) and `topicImpacts` (one entry
 * per parent topic, used by the API to compute the "Concept impact" badge
 * value when a MeSH descriptor resolves to anchored curated topics).
 *
 * Both fields source `Publication.impactScore` after the mirror retirement.
 * The previous per-topic MAX-over-cwids derivation operated on the
 * `publication_topic.impact_score` mirror that has since been dropped;
 * every per-topic value was already equal to the global, so `topicImpacts[]`
 * is now `parentTopicIds.map(id => ({ parentTopicId: id, impactScore: <global> }))`
 * — uniform by construction. Kept for OS index schema backwards-compat and
 * the existing conceptImpactScore consumer in lib/api/search.ts:1272 that
 * MAX-over-anchor-matched-entries (with uniform values, MAX equals the
 * single value when anchor set is non-empty).
 *
 * OMIT-on-empty: doc-level `impactScore` is omitted when
 * `publicationImpactScore` is null; `topicImpacts` is omitted when either
 * the publication has no impact score or it has zero parent topics. An
 * all-empty result is `{}`, matching the previous contract for spread-into-doc.
 *
 * `impactScore` is a `number` (JSON float, not Prisma Decimal) so the
 * OpenSearch float mapping accepts it directly. Decimal(8,4) fits well
 * within float precision.
 *
 * Exported solely for unit testing.
 */
export function buildPubImpactFields(
  publicationImpactScore: { toNumber(): number } | number | null,
  publicationTopics: ReadonlyArray<{ parentTopicId: string }>,
): {
  impactScore?: number;
  topicImpacts?: Array<{ parentTopicId: string; impactScore: number }>;
} {
  const result: {
    impactScore?: number;
    topicImpacts?: Array<{ parentTopicId: string; impactScore: number }>;
  } = {};

  // Doc-level: canonical Publication.impactScore. Skip non-finite values
  // defensively in case a schema migration ever introduces NaN-tainted rows.
  if (publicationImpactScore !== null && publicationImpactScore !== undefined) {
    const n =
      typeof publicationImpactScore === "number"
        ? publicationImpactScore
        : publicationImpactScore.toNumber();
    if (Number.isFinite(n)) result.impactScore = n;
  }

  // Per-topic: one entry per distinct parentTopicId, value mirrors doc-level.
  if (result.impactScore !== undefined) {
    const uniqueParents = new Set(publicationTopics.map((pt) => pt.parentTopicId));
    if (uniqueParents.size > 0) {
      const score = result.impactScore;
      result.topicImpacts = Array.from(uniqueParents, (parentTopicId) => ({
        parentTopicId,
        impactScore: score,
      }));
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// Prisma fetch shapes — the constants both callers MUST use.
// ---------------------------------------------------------------------------

export const PUBLICATION_INDEX_WHERE = {
  // Issue #63 — never index Retraction notices or Errata. Filtering at the
  // query layer keeps `_id`-by-pmid lookups from a retracted paper from ever
  // resolving in the index.
  publicationType: { notIn: [...NEVER_DISPLAY_TYPES] },
} satisfies Prisma.PublicationWhereInput;

export const PUBLICATION_INDEX_INCLUDE = {
  authors: {
    // WCM authorship rows only, for both callers that build a deployed index
    // (etl/search-index/index.ts, lib/edit/search-suppression.ts). These rows
    // feed `authorNames` in `buildPublicationDoc`, a ^2-boosted BM25 field:
    // widening the byline multiplies that field's length on every publication
    // doc, moving BM25 field-length normalization and so every relevance
    // score, with nothing failing. That is a legitimate change to make — but
    // as a decision A/B'd against scripts/search-eval/, not a side effect of
    // an ETL change. Against deployed data it filters nothing, structurally:
    // the only writer that runs deployed, `buildAuthorshipRows` in
    // etl/reciter/index.ts, skips authors outside `ourCwidSet` and returns an
    // `AuthorshipRow` whose `cwid` is a non-nullable `string`, and the FK that
    // could mint one with no writer involved (`PublicationAuthor.scholar` is
    // `onDelete: SetNull`) never fires, because no deployed path hard-deletes
    // a `Scholar` — only `seed/index.ts` does, and departures soft-delete via
    // `deletedAt`. So no deployed environment holds a null-cwid row. Staging
    // was counted as a check on that (0 of 285,587, 2026-09); other
    // environments were not counted. But `seed/publications.ts` writes non-WCM
    // rows, so an index built from a seeded dev database does lose those names.
    // `buildPublicationDoc` itself does not filter — a caller passing its own
    // rows keeps the full byline.
    where: { cwid: { not: null } },
    orderBy: { position: "asc" },
    include: {
      scholar: {
        select: {
          cwid: true,
          slug: true,
          preferredName: true,
          deletedAt: true,
          status: true,
          // #718 — needed by the alumni keep-rule: a pub authored by an
          // `affiliate_alumni` is retained even though that author is hidden
          // (soft-deleted) and so contributes no displayable chip.
          roleCategory: true,
          // #837 — per-author department, used to build the publications-tab
          // Department facet (`wcmAuthorDepartments`). The FK `deptCode` is the
          // stable facet key (same convention as the People-tab bare-dept key);
          // `department.name` is the long-tail free-text fallback for scholars
          // without an FK-resolved code (`name:<deptName>`), mirroring
          // `buildPeopleDoc`'s `deptDivKeys`. Only consumed under
          // `SEARCH_PUB_DEPARTMENT_FILTER`; emitted unconditionally (omit-on-
          // empty), so a reindex populates the field for the eventual flip.
          deptCode: true,
          primaryDepartment: true,
          department: { select: { name: true } },
          // Institution facet (`wcmAuthorInstitutions`) — `Scholar.primaryOrgCode`
          // (ED `weillCornellEduPrimaryOrganization`: WCMC, HSS, MSKCC, ...),
          // unioned across the same displayable-author set as `deptCode`.
          // Only consumed under `SEARCH_PUB_INSTITUTION_FACET`; emitted
          // unconditionally (omit-on-empty) so a reindex populates it.
          primaryOrgCode: true,
        },
      },
    },
  },
  // Issue #259 §1.6 — ReciterAI parent-topic IDs feed both the OR-of-evidence
  // pub filter and the post-#316 PR-B-finalize `topicImpacts[]` derivation
  // (impactScore comes from Publication directly, see buildPubImpactFields).
  // `buildReciterParentTopicIdField` does its own Set-based dedup;
  // `buildPubImpactFields` dedups by parentTopicId too, so the query doesn't
  // need `distinct`.
  publicationTopics: { select: { parentTopicId: true } },
} satisfies Prisma.PublicationInclude;

export type PublicationForIndex = Prisma.PublicationGetPayload<{
  include: typeof PUBLICATION_INDEX_INCLUDE;
}>;

export const PEOPLE_INDEX_WHERE = {
  // Suppressed scholars (status !== 'active') are excluded at the query layer
  // — Phase 4b's build-time half is publication-suppression only (the spike's
  // reassuring scoping finding); scholar suppression is already correct here.
  //
  deletedAt: null,
  status: "active",
  // #2202 — this NOW carries the whole eligibility carve. It used to be the
  // soft-delete half only, with #536's isPubliclyDisplayed(roleCategory) applied
  // separately in-memory in etl/search-index/index.ts. That split left a hole:
  // buildScholarOps (lib/edit/search-suppression.ts) re-indexes anything passing
  // this where-clause, so an /edit reflect on a prod doctoral student — bare
  // `doctoral_student`, no soft-delete — would have put them back into the people
  // index. The ETL's in-memory filter stays as belt-and-braces.
  //
  // `notIn` alone would also drop role_category IS NULL rows (SQL three-valued
  // logic: NULL NOT IN (...) is NULL, not true), so NULL is admitted explicitly.
  // NULL means un-backfilled, not hidden — isPubliclyDisplayed(null) is true too.
  //
  // #2222 — the carve now lives in lib/eligibility.ts so the home hero count can
  // spread the SAME fragment: "advertised" and "findable" must be one predicate,
  // not two that agree by hand.
  ...publicRoleWhere(),
} satisfies Prisma.ScholarWhereInput;

export const PEOPLE_INDEX_SELECT = {
  cwid: true,
  slug: true,
  preferredName: true,
  fullName: true,
  postnominal: true,
  primaryTitle: true,
  primaryDepartment: true,
  overview: true,
  // Phase 2 — replaces the Phase-1 hard-coded "Faculty" placeholder.
  // Sourced from ED ETL deriveRoleCategory (see etl/ed/index.ts).
  roleCategory: true,
  // Issue #8 item 4 — combined "Department / division" facet:
  // pull the FK-resolved names so we can render "Cardiology — Medicine"
  // bucket labels and "Cardiology · Department of Medicine" person rows
  // without an extra DB hit at query time.
  deptCode: true,
  divCode: true,
  department: { select: { name: true } },
  division: { select: { name: true } },
  topicAssignments: { orderBy: { score: "desc" } },
  // #1366 — this scholar's per-publication parent-topic rows, for the precomputed
  // `areaCounts` (distinct on-topic pub count per parent topic) the People reason
  // line reads O(1) — same doc-precompute pattern as `meshSubtreeCounts`. Suppressed
  // / hidden pmids are filtered in `buildPeopleDoc` against the kept-authorship set.
  publicationTopics: { select: { pmid: true, parentTopicId: true } },
  // UNFILTERED by source (#2081, #2239). `piRoleEver` must see the same rows the
  // funding index does (RePORTER kept, #2285), and `grantCount` counts the
  // population the profile Funding section lists, which includes
  // prior-institution RePORTER awards. hasActiveGrants / activePiGrantCount
  // re-apply the `source != 'RePORTER'` filter in `buildPeopleDoc` (`wcmGrants`).
  grants: true,
  authorships: {
    // Issue #63 — drop Retraction / Erratum so retracted-paper titles
    // and MeSH don't pull a person into search results for unrelated
    // queries. Filtering on the related publication keeps the rollup
    // shape unchanged for everything else.
    where: {
      isConfirmed: true,
      publication: { publicationType: { notIn: [...NEVER_DISPLAY_TYPES] } },
    },
    include: {
      publication: {
        // Issue #21 — `abstract` joins via the existing publication FK;
        // we de-dup at the field level (one copy per pmid) rather than
        // repeating by authorship position the way titles/mesh do.
        select: { title: true, meshTerms: true, abstract: true },
      },
    },
  },
  // POPS clinical data — populated by the etl/pops step from weillcornell.org.
  // All three are Json? columns; coerced to typed arrays in buildPeopleDoc.
  //   popsBoardCertifications: [{ board, specialty }]
  //   popsSpecialties:         string[]  (primary specialties)
  //   popsExpertise:           string[]  (problem_procedure)
  popsBoardCertifications: true,
  popsSpecialties: true,
  popsExpertise: true,
  // #2300 — plain scalar columns, no relation complexity. `hasClinicalProfile`
  // (ED-LDAP-derived) feeds the `isClinical` facet; `professorialRank`
  // (ASMS-authoritative, see `lib/faculty-rank.ts`) feeds the `professorialRank`
  // facet. Both are direct copies onto the doc in `buildPeopleDoc` below.
  hasClinicalProfile: true,
  professorialRank: true,
  // Research type facet (lib/research-type.ts).
  labPubs5y: true,
  clinicalPubs5y: true,
  // `isPhysician` (lib/medical-degree.ts), same rule as Matcha.
  educations: { select: { degree: true } },
  // Institution facet — `Scholar.primaryOrgCode` (ED
  // `weillCornellEduPrimaryOrganization` code: WCMC, HSS, MSKCC, NYP, ...).
  // Plain scalar, direct copy onto the doc in `buildPeopleDoc` below.
  primaryOrgCode: true,
  // Avatar gate — the persisted directory-photo verdict (etl/headshot). Copied
  // onto the doc so a people hit can skip the directory request for a scholar
  // known to have no photo (`headshotUrl`, lib/headshot.ts).
  hasHeadshot: true,
} satisfies Prisma.ScholarSelect;

export type ScholarForIndex = Prisma.ScholarGetPayload<{
  select: typeof PEOPLE_INDEX_SELECT;
}>;

// ---------------------------------------------------------------------------
// Document builders.
// ---------------------------------------------------------------------------

/**
 * #718 — when enabled, the publications index excludes any publication whose
 * displayable WCM author set is empty: its only WCM author(s) are soft-deleted
 * hidden identity classes (overwhelmingly doctoral students under #536) or are
 * fully suppressed. Such a row renders with no attributable WCM author, and for
 * trainees it often reflects pre-WCM work that was never WCM output. Default
 * OFF, so merging is inert — an operator sets `SEARCH_REQUIRE_DISPLAYABLE_AUTHOR`
 * in the search-index ETL env (and the app env, for the live suppression
 * reconciler) and reindexes (the reindex-then-flip pattern). Reversible by
 * clearing the flag and reindexing.
 */
export function isRequireDisplayableAuthorEnabled(): boolean {
  return process.env.SEARCH_REQUIRE_DISPLAYABLE_AUTHOR === "on";
}

/**
 * Build the OpenSearch publication `_source` for `p`. Pure — given the row
 * and the loaded suppression set, the output is deterministic.
 *
 * Returns `null` when the publication is dark — an explicit whole-pub
 * takedown OR derived-dark (every confirmed, site-visible WCM author has
 * a per-author hide), per ADR-005 / `self-edit-spec.md` audit query B. The
 * caller skips emitting a `null` doc; on a from-scratch rebuild
 * (`ensureIndex` drops + recreates) the dark pmid simply never enters the
 * index. The caller wraps non-null as
 * `{ pmid: p.pmid, doc: buildPublicationDoc(p, sup) }` for the bulk action;
 * `_id` is set by the caller.
 *
 * Phase 4b C3 — the publication-suppression integration is here:
 *   - drops per-author-hidden cwids from `wcmAuthorRows` (chips / facets);
 *   - returns `null` for dark pmids (whole-pub or derived-dark).
 */
export function buildPublicationDoc(
  p: PublicationForIndex,
  sup: PublicationSuppressions,
  opts: { requireDisplayableAuthor?: boolean } = {},
): Record<string, unknown> | null {
  // Derived-dark gate (ADR-005 / self-edit-spec.md audit query B).
  //
  // `confirmedWcmCwids` is the publication's confirmed, site-visible WCM
  // author set — `isConfirmed`-filtered. It is DELIBERATELY different from
  // `wcmAuthorRows` below, which keeps its existing non-`isConfirmed`
  // membership: the rendered chips / facets have always carried WCM authors
  // regardless of authorship-confirmation state, and 4b is additive (the
  // spike §4 Additivity principle — existing filters stay; suppression is
  // layered on). The dark-gate contract is over CONFIRMED-WCM authors only;
  // the chip contract is broader. The two sets are not the same set.
  const confirmedWcmCwids = p.authors
    .filter(
      (a) =>
        a.isConfirmed &&
        a.scholar &&
        !a.scholar.deletedAt &&
        a.scholar.status === "active",
    )
    .map((a) => a.scholar!.cwid);
  if (isPublicationDark(sup, p.pmid, confirmedWcmCwids)) return null;

  const authorNames = p.authors
    .map((a) => a.externalName ?? a.scholar?.preferredName ?? "")
    .filter(Boolean)
    .join(", ");

  const wcmAuthorRows = p.authors.filter(
    (a) =>
      a.scholar &&
      !a.scholar.deletedAt &&
      a.scholar.status === "active" &&
      !isAuthorHidden(sup, p.pmid, a.scholar.cwid),
  );
  const wcmAuthors = wcmAuthorRows.map((a) => ({
    cwid: a.scholar!.cwid,
    slug: a.scholar!.slug,
    preferredName: a.scholar!.preferredName,
    position: a.position,
    // The author's role ON THIS PAPER, per person. `wcmAuthorPositions` below is a paper-level
    // UNION across every WCM author, so on a paper with a WCM first-author and a WCM middle-author
    // it holds ["first","middle"] and cannot say which is which — right on single-author papers and
    // silently wrong on collaborations, which is the worst shape a bug can take. This field is the
    // per-person fact, and both are now derived from ONE classifier so they cannot drift.
    role: authorRole(a),
  }));

  // #718 — exclude the publication when no WCM author is publicly displayable
  // (every WCM author is soft-deleted/hidden — e.g. a doctoral student under
  // #536 — or suppressed). `wcmAuthorRows`/`wcmAuthors` is exactly the rendered
  // chip set, so an empty list is precisely the "author-less row" condition.
  // The derived-dark gate above (isPublicationDark) only fires when the
  // CONFIRMED set is fully hidden; it returns false for an EMPTY confirmed set,
  // so this is the distinct zero-displayable-author case. Flag-gated, default off.
  //
  // Alumni exception: an `affiliate_alumni` author is a legitimate (former) WCM
  // person whose work is real WCM output, unlike a current trainee. Alumni are a
  // hidden class (soft-deleted, no chip), so they never appear in `wcmAuthors`;
  // keep the pub anyway when one authored it — it renders via the unstructured
  // byline fallback (#775), name as plain text, no link.
  if (opts.requireDisplayableAuthor && wcmAuthors.length === 0) {
    const hasAlumniAuthor = p.authors.some(
      (a) => a.scholar?.roleCategory === "affiliate_alumni",
    );
    if (!hasAlumniAuthor) return null;
  }

  // WCM author position roles (issue #8 follow-up). For each WCM author
  // on the paper, classify their position into {first, senior, middle}
  // and union the results so a paper with one WCM first-author and one
  // WCM middle-author shows up under both filters. Single-author papers
  // count as both first AND senior — matches CV / promotion-committee
  // convention (sole authorship = highest possible authorship signal).
  const wcmAuthorPositions = new Set<string>();
  for (const a of wcmAuthorRows) {
    // Same classifier as the per-author `role` above — the facet's "senior" is this vocabulary's
    // "last", and a sole author counts as BOTH, which is the convention the union already encoded.
    const role = authorRole(a);
    if (role === "sole") {
      wcmAuthorPositions.add("first");
      wcmAuthorPositions.add("senior");
      continue;
    }
    wcmAuthorPositions.add(role === "last" ? "senior" : role);
  }

  // #837 — union of the departments of this pub's displayable WCM authors.
  // A paper appears under EVERY department any of its WCM authors belongs to
  // (multiple co-authors in different departments → multiple keys), so a
  // single `terms` aggregation/filter on this keyword array OR's within the
  // axis cleanly — the same denormalized-keyword pattern as
  // `wcmAuthorCwids` / `wcmAuthorPositions`. Keys mirror `buildPeopleDoc`'s
  // dept facet: the FK `deptCode` when present, else a `name:<deptName>`
  // long-tail key for scholars without an FK-resolved code, so the existing
  // `resolveDeptDivLabels()` map renders bucket labels with no new lookup.
  // Derived from `wcmAuthorRows` (the rendered chip set), so a suppressed /
  // hidden author never contributes a department. Default empty → field
  // omitted (omit-on-empty), so `_source` consumers distinguish "no signal"
  // from "[]" and the index size is unchanged for pubs with no WCM dept.
  const wcmAuthorDepartments = new Set<string>();
  for (const a of wcmAuthorRows) {
    // A student author's program unit is not a public department.
    if (NON_ACADEMIC_DEPT_NAMES.has(a.scholar!.department?.name ?? "")) continue;
    if (a.scholar!.deptCode) {
      wcmAuthorDepartments.add(a.scholar!.deptCode);
    } else {
      const deptName = a.scholar!.department?.name ?? a.scholar!.primaryDepartment;
      if (deptName) wcmAuthorDepartments.add(`name:${deptName}`);
    }
  }
  // Institution facet — union of the displayable WCM authors' `primaryOrgCode`
  // (same author set + omit-on-empty contract as `wcmAuthorDepartments`).
  const wcmAuthorInstitutions = new Set<string>();
  for (const a of wcmAuthorRows) {
    if (a.scholar!.primaryOrgCode) wcmAuthorInstitutions.add(a.scholar!.primaryOrgCode);
  }

  const mesh = extractMeshLabels(p.meshTerms);
  const meshUis = extractMeshDescriptorUis(p.meshTerms);

  // Issue #259 §1.6 — ReciterAI parent-topic IDs. `parentTopicId` is
  // non-nullable on PublicationTopic (it's part of the composite PK
  // `[pmid, cwid, parentTopicId]` per prisma/schema.prisma:744), so no
  // null filter is needed. The helper handles dedup + omit-on-empty.
  const reciterParentTopicIdField = buildReciterParentTopicIdField(
    p.publicationTopics,
  );

  // Issue #259 §1.8 (consumer-migrated in #316 PR-B) — doc-level
  // `impactScore` from `Publication.impactScore` and per-topic MAX
  // `topicImpacts` from publication_topic. OMIT-on-empty per field
  // independently; fully empty pubs write neither.
  const pubImpactFields = buildPubImpactFields(p.impactScore, p.publicationTopics);

  // Translational stage facet — the stage to show, or null (NA, low
  // confidence, never classified). The rule lives in `displayStage`.
  const translationalStage = displayStage(p.translationalStage, p.translationalStageConfidence);

  return {
    pmid: p.pmid,
    title: p.title,
    journal: p.journal,
    year: p.year,
    publicationType: p.publicationType,
    // OMIT-on-empty keyword: only pubs with a displayable translational stage
    // write this field (`SEARCH_PUBS_TRANSLATIONAL_STAGE_FACET`).
    ...(translationalStage ? { translationalStage } : {}),
    citationCount: p.citationCount,
    // OMIT-on-empty integer: clinical articles citing the paper, less the
    // authors' own (`publication.clinical_cite_count`, etl:clinical-citations).
    // Only cited pubs write it, so a `range` or `exists` filter finds them.
    ...(p.clinicalCiteCount > 0 ? { clinicalCiteCount: p.clinicalCiteCount } : {}),
    // OMIT-on-empty integers, the same contract: patent families, trials and
    // guidelines citing the paper (`publication.patent_family_count`,
    // `trial_count`, `guideline_count`). Matcha's translational record counts
    // the PAPERS that carry one (`lib/api/matcha-translational-record.ts`).
    ...(p.patentFamilyCount > 0 ? { patentFamilyCount: p.patentFamilyCount } : {}),
    ...(p.trialCount > 0 ? { trialCount: p.trialCount } : {}),
    ...(p.guidelineCount > 0 ? { guidelineCount: p.guidelineCount } : {}),
    dateAddedToEntrez: p.dateAddedToEntrez,
    doi: p.doi,
    pmcid: p.pmcid,
    pubmedUrl: p.pubmedUrl,
    meshTerms: mesh.join(" "),
    // Issue #259 — OMIT-on-empty: pubs whose mesh_terms yielded no UIs
    // write nothing for this field, mirroring reciterParentTopicId.
    ...(meshUis.length > 0 ? { meshDescriptorUi: meshUis } : {}),
    // Issue #32 — index abstract text on the publications doc so thematic
    // queries (e.g. "psychiatric comorbidities") can match the paper itself,
    // not just the scholar. Empty/missing abstracts are stored as "".
    abstract: p.abstract ?? "",
    hasAbstract: Boolean(p.abstract),
    authorNames,
    wcmAuthors,
    wcmAuthorPositions: Array.from(wcmAuthorPositions),
    // Issue #88 — flat CWID array for the Author facet aggregation.
    wcmAuthorCwids: wcmAuthors.map((a) => a.cwid),
    // #837 — OMIT-on-empty keyword array of the displayable WCM authors'
    // department keys for the Publications-tab Department facet. Pubs whose
    // WCM authors carry no department write nothing for this field.
    ...(wcmAuthorDepartments.size > 0
      ? { wcmAuthorDepartments: Array.from(wcmAuthorDepartments) }
      : {}),
    // Institution facet — OMIT-on-empty keyword array of the displayable WCM
    // authors' `primaryOrgCode`s (`SEARCH_PUB_INSTITUTION_FACET`).
    ...(wcmAuthorInstitutions.size > 0
      ? { wcmAuthorInstitutions: Array.from(wcmAuthorInstitutions) }
      : {}),
    // Issue #259 §1.6 — OMIT-on-empty: pubs with zero publication_topic
    // rows write nothing for this field, not an empty array. Lets `_source`
    // consumers distinguish "no signal" from "[]".
    ...reciterParentTopicIdField,
    // Issue #259 §1.8 — same OMIT-on-empty contract for the doc-level
    // impact aggregates.
    ...pubImpactFields,
    // Issue #316 PR-C follow-up — GPT-generated impact justification.
    // OMIT-on-empty: null/blank justifications write nothing.
    ...(typeof p.impactJustification === "string" && p.impactJustification.length > 0
      ? { impactJustification: p.impactJustification }
      : {}),
  };
}

/**
 * Build the OpenSearch people `_source` for `s`. Applies the
 * publication-suppression delta to the scholar's authorship rollup —
 * self-hidden authorships (`isAuthorHidden(sup, pmid, s.cwid)`) and dark
 * pmids (`sup.darkPmids`) are skipped from `publicationTitles` /
 * `publicationMesh` / `publicationAbstracts` (the search-matched content
 * fields), from `publicationCount` and `isComplete` (one filtered count
 * shared between the two), and from `mostRecentPubDate`.
 *
 * No derived-dark check is needed here (people side): if the scholar is a
 * displayed author the pub isn't derived-dark from their authorship; if
 * they hid it the per-author rule already skips. Same reasoning as the
 * 4a plan §4 profile.ts own-list.
 *
 * Four sidecar queries are issued via the same `client` (the complete
 * extra-data surface — `PEOPLE_INDEX_SELECT` alone is not sufficient):
 *
 *   - **`mostRecentPubDate`** (`index.ts:406`-style query) — an inline
 *     N+1; plan §2.2 records why it is NOT consolidated into the
 *     `s.authorships` join (the two queries have different
 *     `publicationType` filters; consolidating would change behavior for
 *     scholars whose latest pub is a retraction).
 *   - **`centerCodes`** — the scholar's `centerMembership` rows
 *     (`index.ts:486`-style fold into `deptDivKey`). The batch indexer
 *     accepts N per-scholar queries here in exchange for the fast-path
 *     getting the one-cwid variant naturally; the prior whole-table
 *     `centerCodesByCwid` preload is dropped.
 *   - **`chairedDepartments`** (issue #532) — `OrgUnitRoleAssignment` rows
 *     for `cwid = s.cwid`, `entityType: "department"` (#2542 contract A —
 *     `Department.chairCwid` no longer exists). The assignment is written
 *     by the ED ETL immediately after its ADR-002 chair-detection +
 *     `field_override(leaderCwid)` precedence consult (#2560), so reading it
 *     here surfaces the same authoritative chair set the retired column did.
 *     Usually 0 rows; occasionally 1; rarely >1 (cross-dept chairs do exist
 *     at WCM).
 *   - **`chieffedDivisions`** (issue #532) — same shape for
 *     `entityType: "division"`. ADR-002 Path B (`detectDivisionChief`) + the
 *     `field_override(leaderCwid)` consult have already settled the value
 *     the assignment row carries.
 *
 * Returns `null` when the scholar is not indexable (forward-compat: with
 * current callers the scholar row is always `PEOPLE_INDEX_WHERE`-filtered,
 * so the path is never hit at runtime — but the return type lets a future
 * caller centralize the delete-vs-reindex decision in the builder).
 *
 * Phase 4b C4 — publication-suppression integration on the people side.
 */
export async function buildPeopleDoc(
  s: ScholarForIndex,
  client: Pick<
    PrismaClient,
    | "centerMembership"
    | "divisionMembership"
    | "publicationAuthor"
    | "department"
    | "division"
    | "scholarFamily"
    | "scholarTool"
    | "orgUnitRoleAssignment"
  >,
  sup: PublicationSuppressions,
  // Issue #824 §4c — OPTIONAL public method-family overlay gate. When provided
  // (the ETL + the live reconciler pass it, loaded with `forceSensitive: true`),
  // the builder emits a `methodFamily` rollup of the scholar's overlay-VISIBLE
  // families. When OMITTED — every existing test, and any caller that doesn't
  // want the rollup — the builder NEVER touches `client.scholarFamily` and never
  // emits the field, so the produced doc is byte-identical to today.
  gate?: FamilyOverlayGate,
  // D-exact (search reason-from-doc) — OPTIONAL MeSH ancestor context. When
  // provided (the ETL + live reconciler load it once via `loadMeshAncestorContext`
  // and pass it), the builder emits `meshSubtreeCounts`: per-concept distinct-pub
  // counts the People reason line reads with an O(1) lookup (no publications-index
  // agg). When OMITTED — every existing test, any caller that doesn't want it —
  // the field is never emitted and the doc is byte-identical to today.
  meshAncestors?: MeshAncestorContext,
  // #2113 — OPTIONAL corpus-wide `overview` field_override map (from
  // `loadOverviewOverrides`), keyed by cwid. When provided, the builder
  // applies the SAME read-merge semantics as `getEffectiveOverview`
  // (`lib/api/manual-layer.ts`): an override row with value `""` means the
  // scholar cleared their bio (indexed overview is empty, matching a
  // never-had-one scholar); a non-empty override value wins over the raw
  // ETL `Scholar.overview` column; no entry for the cwid falls back to the
  // ETL column. When OMITTED — every existing test, and any caller that
  // doesn't pass it — the builder falls back to the raw ETL column for
  // every scholar, so the produced doc is byte-identical to today.
  overviewOverrides?: Map<string, string>,
  // #2300 — OPTIONAL corpus-wide `esiEligible` map (from
  // `loadEsiEligibilityByCwid`), keyed by cwid. Labeled "Early Stage
  // Investigator" everywhere a human reads it (facet label / chip / tooltip);
  // `esiEligible` is the pre-existing internal code vocabulary
  // (`lib/api/match-researchers.ts`) and is kept as-is. When PROVIDED, the
  // builder writes `doc.esiEligible` as an explicit boolean for every scholar
  // in the map (`false` when the map has no entry for this cwid — matches
  // `deriveGrantSignals`' own conservative "unknown degree year -> not
  // eligible" posture, never a different default). When OMITTED — every
  // existing test, and any caller that doesn't pass it — the field is never emitted,
  // so the produced doc is byte-identical to today.
  esiEligibleByCwid?: Map<string, boolean>,
  // OPTIONAL per-cwid clinical-trial evidence (`loadTrialEvidenceByCwid`).
  // When OMITTED the trial fields are never emitted (byte-identical doc).
  trialEvidenceByCwid?: Map<string, TrialEvidence>,
  // #2081 — OPTIONAL active grant-suppression set (`loadAllGrantSuppressions`),
  // the same set the funding index drops rows by. Feeds `piRoleEver` so a
  // suppressed PI row no longer counts toward "PI (ever)" while rendering no
  // chip. When OMITTED no row is treated as suppressed.
  suppressedGrants?: ReadonlySet<string>,
  // #2239 — OPTIONAL funding-section visibility (`loadFundingVisibility`): the
  // #160 grant suppressions and `hideFunding` section overrides the profile
  // applies to its Funding list, so `grantCount` counts that same population.
  // When OMITTED no row is treated as suppressed or hidden.
  fundingVisibility?: FundingVisibility,
): Promise<Record<string, unknown> | null> {
  // #2113 — effective overview, read-merged against the override map (see
  // the parameter doc above). Drives both `overview` / `overviewLength`
  // below and the `isComplete` sparse-profile gate.
  const overrideValue = overviewOverrides?.get(s.cwid);
  const effectiveOverview: string | null =
    overrideValue !== undefined ? (overrideValue === "" ? null : overrideValue) : s.overview;

  // Title-field repetition by authorship position.
  const titleParts: string[] = [];
  // D-exact — per-concept distinct-publication counter. Keyed by ANCESTOR concept
  // descriptor UI; each scholar pub increments a concept AT MOST ONCE (the
  // per-pub union below), so a pub carrying two in-subtree descriptors counts once
  // for their shared ancestor. Only populated when `meshAncestors` was passed.
  const subtreeAgg = meshAncestors ? new Map<string, number>() : null;
  // Per-term aggregation for the min-evidence threshold.
  const termAgg = new Map<
    string,
    { distinctPubs: number; hasFirstOrLast: boolean; weightedCount: number }
  >();
  // Issue #310 / SPEC §6.1.3 — per-descriptor-UI aggregation, parallel to
  // `termAgg`. Feeds the `publicationMeshUi` keyword rollup the v3 topic-shape
  // attribution boost filters on (`terms { publicationMeshUi: descendantUis }`).
  // The people index's `publicationMesh` holds analyzed *label text*, so it
  // cannot be matched against MeSH descriptor UIs — this dedicated keyword set
  // is what makes the descendant-UI subsumption filter possible. The set is
  // dedup-only (no weight repetition): the attribution filter is binary
  // membership, not BM25 scoring. The SAME min-evidence threshold as the label
  // field is applied below, so drive-by single-mention descriptors don't fire
  // the boost.
  const uiAgg = new Map<string, { distinctPubs: number; hasFirstOrLast: boolean }>();
  // CONTRACT A — per-label distinct-publication frequency for the `topMeshTerms`
  // rollup (the People-tab "TOPICS" identity hint). Counts each MeSH descriptor
  // LABEL once per distinct publication it appears on (deduped within a pub),
  // matching `lib/api/profile.ts`'s `aggregateKeywords` semantics. Built over the
  // SAME suppression-filtered authorship set as `publicationMesh` below, so a
  // hidden / dark pub never contributes a label.
  const topMeshAgg = new Map<string, { count: number; ui: string | null }>();
  // Issue #21 — collect each scholar's abstract texts (one copy per pmid;
  // duplicates can occur if the same publication shows up twice in a
  // listing, so dedupe).
  const abstractParts: string[] = [];
  const seenAbstractPmids = new Set<string>();
  // #1366 — the suppression-filtered pmid set, so `areaCounts` (built after the
  // loop from `s.publicationTopics`) counts only pubs that survive the SAME
  // hidden/dark filter as every other rollup here.
  const keptPmids = new Set<string>();

  // POPS clinical fields — derived from POPS JSON columns on the scholar row
  // (populated by the etl/pops step). All three follow the OMIT-on-empty
  // convention (topMeshTerms pattern): don't emit the key when the array is
  // empty, so `_source` consumers distinguish "no POPS data" from "[]".
  // The JSON columns come back as parsed JSON at runtime; guard null /
  // non-array defensively before coercing to typed arrays.
  //
  // #1367 Gap 1 — hoisted ABOVE the per-pub loop (was after it) so
  // `clinicalAnchorResult.anchors` is available while iterating authorships
  // below, to build `clinicalOnTopicCounts`. This block depends only on `s`
  // and `meshAncestors`, both available at function entry, so the hoist is
  // behavior-preserving for every field it already produced.
  const boardCertSpecialties: string[] = (() => {
    const raw = s.popsBoardCertifications;
    if (!Array.isArray(raw)) return [];
    const out: string[] = [];
    for (const item of raw) {
      if (item && typeof item === "object" && "specialty" in item) {
        const sp = (item as { specialty: unknown }).specialty;
        if (typeof sp === "string" && sp.length > 0) out.push(sp);
      }
    }
    return out;
  })();
  const primarySpecialties: string[] = (() => {
    const raw = s.popsSpecialties;
    if (!Array.isArray(raw)) return [];
    return raw.filter((x): x is string => typeof x === "string" && x.length > 0);
  })();
  // clinicalSpecialties = board-cert ∪ primary_specialties, deduped
  // case-insensitively. Board-cert entries come first; first occurrence wins
  // for the canonical casing.
  const clinicalSpecialtiesMap = new Map<string, string>();
  for (const specialty of boardCertSpecialties) {
    const key = specialty.toLowerCase();
    if (!clinicalSpecialtiesMap.has(key)) clinicalSpecialtiesMap.set(key, specialty);
  }
  for (const specialty of primarySpecialties) {
    const key = specialty.toLowerCase();
    if (!clinicalSpecialtiesMap.has(key)) clinicalSpecialtiesMap.set(key, specialty);
  }
  const clinicalSpecialties = Array.from(clinicalSpecialtiesMap.values());
  // clinicalExpertise = popsExpertise (POPS problem_procedure strings).
  const clinicalExpertise: string[] = (() => {
    const raw = s.popsExpertise;
    if (!Array.isArray(raw)) return [];
    return raw.filter((x): x is string => typeof x === "string" && x.length > 0);
  })();
  // clinicalBoardSet = board-cert specialty strings only; used by the
  // result-evidence layer to set the boardCertified label. Stored as a
  // keyword field (not analyzed) so exact membership is recoverable at
  // query time without a DB round-trip.
  const clinicalBoardSet = boardCertSpecialties;
  // #1836 — anchor each specialty to a MeSH disease descriptor's tree numbers so
  // the clinical boost/evidence fire for the whole disease subtree it covers.
  // Only when the ETL passed the ancestor context (which carries the curated
  // specialty→UI map); OMIT-on-empty like the fields above.
  const clinicalAnchorResult = meshAncestors
    ? buildClinicalAnchors(
        clinicalSpecialties,
        clinicalBoardSet,
        meshAncestors.specialtyAnchors,
        meshAncestors.treeNumbersByUi,
      )
    : { tree: [], anchors: [] };

  // #1367 Gap 1 — the scholar's "eligible" pool for the clinical evidence
  // line's on-topic pub count: the number of visible/confirmed pubs carrying
  // ANY MeSH descriptor at all (index-time, MeSH-tag-based — analogous to
  // `methodPubCount`'s post-2020 method-extraction-eligible pool, but this one
  // is MeSH-tag-based rather than date-based). Only accumulated when
  // `meshAncestors` was passed (same guard `subtreeAgg` uses); OMIT-on-zero
  // below.
  let meshTaggedPubCount = 0;
  // #1367 Gap 1 — per-specialty on-topic distinct-pub counts for the clinical
  // evidence line's "N of M eligible publications" display. Keyed by
  // `ClinicalAnchor.specialty`; only populated once `clinicalAnchorResult.anchors`
  // is non-empty. Union-first-then-count-once-per-pub, same discipline as
  // `subtreeAgg` above (a pub matching a specialty via two tree numbers, or two
  // anchor D-codes, still counts once for that specialty). OMIT-on-empty below.
  const clinicalOnTopicAgg = new Map<string, number>();

  let kept = 0;
  for (const a of s.authorships) {
    // Phase 4b C4 — skip pubs the scholar hid + dark pmids. Both keep this
    // authorship out of every content rollup (publicationTitles / Mesh /
    // Abstracts) AND out of publicationCount / isComplete / mostRecentPubDate.
    // No derived-dark check is needed on the people side: if the scholar is
    // a displayed author the pub isn't derived-dark from their authorship;
    // if they hid it the per-author rule already skips. Same reasoning as
    // the 4a plan §4 profile.ts own-list.
    if (isAuthorHidden(sup, a.pmid, s.cwid) || sup.darkPmids.has(a.pmid)) continue;
    kept += 1;
    keptPmids.add(a.pmid);

    const kind = classifyAuthorship(a);
    const weight = AUTHORSHIP_WEIGHTS[kind];

    // Repeat the title `weight` times.
    for (let i = 0; i < weight; i++) titleParts.push(a.publication.title);

    // Issue #21 — abstract: one copy per distinct pmid, no weight repetition.
    if (a.publication.abstract && !seenAbstractPmids.has(a.pmid)) {
      seenAbstractPmids.add(a.pmid);
      abstractParts.push(a.publication.abstract);
    }

    // {ui,label} pairs — `.map(p => p.label)` is byte-identical to the former
    // `extractMeshLabels(...)`, so `termAgg`/`mesh` behavior is unchanged; the
    // pairs additionally carry the descriptor `ui` for the `topMeshTerms` rollup.
    const meshPairs = extractMeshTermPairs(a.publication.meshTerms);
    const mesh = meshPairs.map((p) => p.label);
    // CONTRACT A — count each LABEL at most once per pub for `topMeshTerms`
    // frequency (deduped within a pub, like `aggregateKeywords`), carrying the
    // first non-null `ui` seen for that label. `termAgg` below intentionally
    // keeps its existing per-occurrence accumulation over the labels.
    const seenTopMeshThisPub = new Set<string>();
    for (const { label, ui } of meshPairs) {
      if (seenTopMeshThisPub.has(label)) continue;
      seenTopMeshThisPub.add(label);
      const agg = topMeshAgg.get(label) ?? { count: 0, ui: null };
      agg.count += 1;
      if (agg.ui === null && ui !== null) agg.ui = ui;
      topMeshAgg.set(label, agg);
    }
    for (const term of mesh) {
      const cur = termAgg.get(term) ?? {
        distinctPubs: 0,
        hasFirstOrLast: false,
        weightedCount: 0,
      };
      cur.distinctPubs += 1;
      if (kind === "firstOrLast") cur.hasFirstOrLast = true;
      cur.weightedCount += weight;
      termAgg.set(term, cur);
    }

    // Issue #310 — accumulate descriptor UIs in lock-step with the labels.
    // `extractMeshDescriptorUis` dedupes within a pub, so each UI counts once
    // per distinct pub here — the same distinct-pub semantics the threshold below uses.
    const pubMeshUis = extractMeshDescriptorUis(a.publication.meshTerms);
    for (const ui of pubMeshUis) {
      const cur = uiAgg.get(ui) ?? { distinctPubs: 0, hasFirstOrLast: false };
      cur.distinctPubs += 1;
      if (kind === "firstOrLast") cur.hasFirstOrLast = true;
      uiAgg.set(ui, cur);
    }

    // D-exact — fold this pub's descriptors up to their ANCESTOR concepts and
    // count each concept ONCE for this pub (the union below is the correctness
    // crux: a pub tagged by two descriptors in the same subtree must count 1, not
    // 2). Only runs when the ETL passed the ancestor context.
    if (subtreeAgg && meshAncestors) {
      const conceptsThisPub = new Set<string>();
      for (const ui of pubMeshUis) {
        const tns = meshAncestors.treeNumbersByUi.get(ui) ?? [];
        for (const concept of ancestorUisFor(meshAncestors.index, ui, tns)) {
          conceptsThisPub.add(concept);
        }
      }
      for (const concept of conceptsThisPub) {
        subtreeAgg.set(concept, (subtreeAgg.get(concept) ?? 0) + 1);
      }
    }

    // #1367 Gap 1 — same `meshAncestors` guard as `subtreeAgg` above (both are
    // MeSH-ancestor-context-dependent rollups; neither is meaningful without it).
    if (meshAncestors) {
      // The "eligible" pool: any visible pub carrying at least one MeSH
      // descriptor counts once, regardless of whether it lands in a clinical
      // anchor's subtree.
      if (pubMeshUis.length > 0) meshTaggedPubCount += 1;

      // Clinical on-topic count: build this pub's tree-number ancestor closure
      // ONCE, then test every specialty anchor against it — union-first-then-
      // count-once-per-pub-per-specialty, mirroring `subtreeAgg`'s
      // `conceptsThisPub` discipline so a pub matching a specialty via two tree
      // numbers (or two anchor D-codes, #2106/#2107) still counts once for that
      // specialty.
      if (clinicalAnchorResult.anchors.length > 0) {
        const closure = new Set<string>();
        for (const ui of pubMeshUis) {
          const tns = meshAncestors.treeNumbersByUi.get(ui) ?? [];
          for (const tn of tns) {
            for (const prefix of treeNumberPrefixes(tn)) closure.add(prefix);
          }
        }
        for (const anchor of clinicalAnchorResult.anchors) {
          if (anchor.tree.some((tn) => closure.has(tn))) {
            clinicalOnTopicAgg.set(
              anchor.specialty,
              (clinicalOnTopicAgg.get(anchor.specialty) ?? 0) + 1,
            );
          }
        }
      }
    }
  }

  // Apply min-evidence threshold and emit term repetitions.
  const meshParts: string[] = [];
  for (const [term, agg] of termAgg.entries()) {
    if (agg.distinctPubs < 2 && !agg.hasFirstOrLast) continue;
    for (let i = 0; i < agg.weightedCount; i++) meshParts.push(term);
  }

  // Issue #310 — same min-evidence gate as the labels above, emitted once per
  // surviving descriptor (a deduped keyword set). A descriptor counts if it
  // appears on >= 2 of the scholar's pubs OR on any first/last-author pub.
  const publicationMeshUi: string[] = [];
  for (const [ui, agg] of uiAgg.entries()) {
    if (agg.distinctPubs < 2 && !agg.hasFirstOrLast) continue;
    publicationMeshUi.push(ui);
  }

  // #1959 — the descriptors the gate above DROPPED, narrowed to those that are an
  // ANCESTOR of a surviving descriptor. `computeMatchProvenance`'s `alsoParent`
  // asks exactly one question — "is `descendantUis[0]` tagged?" — and for every
  // caller that passes ONE descriptor's `[self, ...descendants]` (the search and
  // API routes, i.e. the surface #1959 was measured on) the branch only fires when
  // a tree descendant of that parent survived the gate, so a dropped ancestor of a
  // kept UI is lossless there, while the full dropped set (the long tail of
  // one-off middle-author descriptors) is not worth the `_source` bytes.
  // `lib/api/matcha-spine-run.ts` instead passes a UNION over a merged cluster,
  // where `[0]` is the cluster representative and need not be an ancestor of the
  // descendant that fired — that caller keeps today's gated-only answer for the
  // sibling case, which is the pre-existing union-representative mismatch, not
  // this gate.
  // Absent entirely when `meshAncestors` wasn't passed (same degradation as
  // `meshSubtreeCounts`); OMIT-on-empty otherwise.
  const publicationMeshUiBelowThreshold: string[] = [];
  if (meshAncestors) {
    const keptAncestors = new Set<string>();
    for (const ui of publicationMeshUi) {
      const tns = meshAncestors.treeNumbersByUi.get(ui) ?? [];
      for (const a of ancestorUisFor(meshAncestors.index, ui, tns)) keptAncestors.add(a);
    }
    const kept = new Set(publicationMeshUi);
    for (const ui of uiAgg.keys()) {
      if (kept.has(ui)) continue;
      if (keptAncestors.has(ui)) publicationMeshUiBelowThreshold.push(ui);
    }
  }

  // CONTRACT A — top-8 MeSH descriptor labels by distinct-pub frequency
  // (count DESC, then label ASC). OMIT-on-empty: scholars with no MeSH on any
  // visible pub write nothing for this field (mirrors `publicationMeshUi`).
  const topMeshTerms = topMeshTermsFromCounts(topMeshAgg);
  const trial = trialEvidenceByCwid?.get(s.cwid);

  // D-exact — materialize the per-concept distinct-pub map for the People reason
  // line. `meshSubtreeCounts[conceptUi]` = the scholar's distinct visible pubs
  // with >= 1 descriptor in that concept's subtree (self-inclusive). The query
  // path looks up the RESOLVED concept's UI in O(1) — no publications-index agg.
  // OMIT-on-empty (and absent entirely when `meshAncestors` wasn't passed).
  const meshSubtreeCounts: Record<string, number> | null =
    subtreeAgg && subtreeAgg.size > 0 ? Object.fromEntries(subtreeAgg) : null;

  // #1367 Gap 1 — finalize `meshTaggedPubCount`: `null` when zero (no visible
  // pub carries a MeSH tag, or `meshAncestors` wasn't passed), the same
  // OMIT-on-empty/zero convention `meshSubtreeCounts` uses above.
  const meshTaggedPubCountFinal: number | null = meshTaggedPubCount > 0 ? meshTaggedPubCount : null;

  // #1367 Gap 1 — finalize the per-specialty on-topic map for the clinical
  // evidence line's "N of M eligible publications" count. `null` when empty
  // (no clinical anchors, or none matched any visible pub), mirroring
  // `meshSubtreeCounts`.
  const clinicalOnTopicCounts: Record<string, number> | null =
    clinicalOnTopicAgg.size > 0 ? Object.fromEntries(clinicalOnTopicAgg) : null;

  // #1366 — per-parent-topic distinct-pub map for the research-area reason line.
  // `areaCounts[parentTopicId]` = the scholar's distinct VISIBLE pubs in that
  // parent topic (= `Topic.id` = the matched area slug), read O(1) at query time
  // (no publications-index agg — mirrors `meshSubtreeCounts`). Filtered to the
  // kept-authorship pmid set so a hidden/dark pub never inflates the count.
  // OMIT-on-empty.
  const areaPmidSets = new Map<string, Set<string>>();
  for (const pt of s.publicationTopics ?? []) {
    if (!keptPmids.has(pt.pmid)) continue;
    let set = areaPmidSets.get(pt.parentTopicId);
    if (!set) {
      set = new Set<string>();
      areaPmidSets.set(pt.parentTopicId, set);
    }
    set.add(pt.pmid);
  }
  const areaCounts: Record<string, number> | null =
    areaPmidSets.size > 0
      ? Object.fromEntries(Array.from(areaPmidSets, ([k, v]) => [k, v.size]))
      : null;

  // Issue #233 — `hasActiveGrants` realigned onto NCE 12-month grace
  // semantics so the People-tab Activity facet, the PI facet, and the
  // Funding tab all share one definition of "currently active." Small
  // behavior delta: grants in their NCE window flip from "inactive" to
  // "active" here.
  //
  // PI membership comes from the shared vocabulary (`lib/funding-roles.ts`), which
  // INCLUDES Co-PI. The narrow local set this replaced ({PI, PI-Subaward}) was the
  // root of the facet defect: InfoEd writes Co-PI for the non-contact PD/PI of an
  // NIH multiple-PI award, so a scholar whose only principal-investigator standing
  // is on an MPI award indexed as `piRoleEver: false` and never appeared in the PI
  // facet at all.
  //
  // #2081 — `piRoleEver` ("PI (ever)") is computed with the funding index's own
  // chip predicate over ALL the scholar's grant rows, so the facet counts exactly
  // the displayed scholars who render as a PI chip on a Funding row (RePORTER
  // rows included, suppressed rows excluded). The other grant signals stay
  // scoped to WCM-administered awards (not prior-institution RePORTER history).
  const now = new Date();
  const wcmGrants = s.grants.filter((g) => g.source !== "RePORTER");
  const hasActiveGrants = wcmGrants.some((g) => isFundingActive(g.endDate, now));
  const piRoleEver = hasFundingPiChip(s.grants, suppressedGrants ?? new Set<string>());
  const activePiGrantCount = wcmGrants.reduce((n, g) => {
    if (!isPiRole(g.role)) return n;
    if (!isFundingActive(g.endDate, now)) return n;
    if (isTrainingOnlyGrant(g)) return n;
    return n + 1;
  }, 0);
  // #2113 — was `!!s.overview`, the same raw-column bug this issue fixes:
  // a scholar who cleared their bio via override still had a non-empty ETL
  // column, so the sparse-profile gate never noticed the clearing.
  const isComplete = !!effectiveOverview && kept >= 3 && hasActiveGrants ? true : false;
  const researchTypes = researchTypesFrom(s.labPubs5y, s.clinicalPubs5y);
  // Phase 2 — sourced from ED ETL derivation (lib/eligibility.ts RoleCategory).
  // "unknown" only fires for scholars whose ED ETL has not yet backfilled
  // role_category (transitional state during the first refresh after migration).
  const personType = s.roleCategory ?? "unknown";

  const aoi = s.topicAssignments.map((t) => t.topic).join(" ");

  // Most recent publication date for the "Most recent publication" sort
  // option (spec line 194). Pull from authorships; null-safe. Phase 4b C4
  // filters hidden/dark pmids out of the candidate set with the same
  // predicate as the loop above — `pmid` is added to the `select` to make
  // the filter possible.
  const pubDates = await client.publicationAuthor.findMany({
    // Issue #63 / #1514 — exclude Retraction / Erratum here too, matching the
    // `authorships` select above. Without it a retracted paper can become a
    // scholar's `mostRecentPubDate` sort key even though its title/MeSH are
    // dropped from the doc and it renders nowhere else.
    where: {
      cwid: s.cwid,
      isConfirmed: true,
      publication: { publicationType: { notIn: [...NEVER_DISPLAY_TYPES] } },
    },
    select: { pmid: true, publication: { select: { dateAddedToEntrez: true } } },
  });
  const mostRecentPubDate =
    pubDates
      .filter(
        (p) => !isAuthorHidden(sup, p.pmid, s.cwid) && !sup.darkPmids.has(p.pmid),
      )
      .map((p) => p.publication.dateAddedToEntrez)
      .filter((d): d is Date => d !== null)
      .sort((a, b) => b.getTime() - a.getTime())[0] ?? null;

  // OpenSearch's `completion` suggester matches a PREFIX of the input
  // string (not tokens within it), so feeding only `preferredName` ("M.
  // Cary Reid") means queries like "Cary" or "Reid" never resolve. Add a
  // suggestion input for every trailing-token slice ("Cary Reid", "Reid")
  // plus a "Last, First" variant so middle-name and last-name search both
  // work without changing the mapping. The suggest API resolves matched
  // docs back to preferredName via mget, so the dropdown still shows the
  // canonical full name regardless of which slice matched.
  const displayName = s.postnominal
    ? `${s.preferredName}, ${s.postnominal}`
    : s.preferredName;
  const nameSuggestInputs: Array<{ input: string; weight: number }> = [
    { input: displayName, weight: 100 },
    // CWID is the canonical scholar identifier; a prefix match resolves
    // back to the canonical preferredName via mget in suggestNames(),
    // so a paste of "pja2002" surfaces the same row a name lookup would.
    { input: s.cwid, weight: 99 },
  ];
  const slices = trailingNameSlices(s.preferredName);
  for (const slice of slices) {
    nameSuggestInputs.push({ input: slice, weight: 95 });
  }
  // "First Last" with middle tokens dropped — so "Ronald Crystal" matches
  // "Ronald G. Crystal". Apply to both preferredName and fullName since the
  // two can differ (e.g. fullName carries an unabridged middle name).
  const firstLastFromPreferred = firstLastSlice(s.preferredName);
  if (firstLastFromPreferred) {
    nameSuggestInputs.push({ input: firstLastFromPreferred, weight: 92 });
  }
  const firstLastFromFull = firstLastSlice(s.fullName);
  if (firstLastFromFull && firstLastFromFull !== firstLastFromPreferred) {
    nameSuggestInputs.push({ input: firstLastFromFull, weight: 92 });
  }
  const lastName = slices[slices.length - 1];
  if (lastName) {
    nameSuggestInputs.push({
      input: `${lastName}, ${s.preferredName}`,
      weight: 90,
    });
  }
  if (s.primaryTitle) {
    nameSuggestInputs.push({
      input: `${displayName} — ${s.primaryTitle}`,
      weight: 80,
    });
  }

  // Combined dept/division/center facet keys. The field is multi-valued
  // so a scholar with a primary appointment AND center memberships
  // contributes one bucket per affiliation. Labels are resolved
  // server-side in the page (see PeopleResults) — the keys here are
  // stable identifiers, the display strings come from Prisma.
  const deptName = s.department?.name ?? s.primaryDepartment ?? null;
  const divisionName = s.division?.name ?? null;
  const deptDivKeys: string[] = [];
  if (s.deptCode) {
    // Always emit the bare department key so the facet rail surfaces a
    // department roll-up bucket (e.g. "Medicine 682") alongside the
    // per-division detail buckets (#154 follow-up). Without this, scholars
    // who have a division (Cardiology, GI, etc.) only contribute to the
    // composite "Cardiology — Medicine" bucket and the umbrella department
    // disappears from the list when other facets narrow the result set.
    deptDivKeys.push(s.deptCode);
    if (s.divCode) {
      deptDivKeys.push(`${s.deptCode}--${s.divCode}`);
    }
  } else if (deptName) {
    // Long-tail: no FK code, free-text dept name. Use the name itself
    // as the key so the facet stays useful during the ED-backfill window.
    deptDivKeys.push(`name:${deptName}`);
  }
  // Per-scholar center memberships — sidecar query (see JSDoc). The batch
  // indexer now issues N of these instead of one whole-table preload; the
  // fast-path gets the one-cwid variant for free.
  //
  // #552 Phase 6 — gate the facet keys on the §3.3 active predicate (the same
  // `isCenterMembershipActive` the public page uses). An inactive (lapsed) or
  // pending membership emits NO facet key, so an expired member drops out of
  // the center's People-tab bucket on the next nightly rebuild — consistent
  // with PR-4's public page. Date-derived status re-evaluates every rebuild
  // automatically; no new step.
  //
  // #1074 — only the `center:<code>` key belongs in the combined
  // dept/division/center facet. Center *programs* are intentionally NOT emitted
  // here: a per-program facet is a center-page concern (#906/#911, sourced
  // directly from Prisma in lib/api/centers.ts), and a raw `centerProgram:<code>`
  // bucket leaked into the global People-tab browse facet with no label
  // resolution. Keeping programs off this field is the fix at the source.
  const centerToday = new Date().toISOString().slice(0, 10);
  const centerRows = await client.centerMembership.findMany({
    where: { cwid: s.cwid },
    select: {
      centerCode: true,
      startDate: true,
      endDate: true,
      membershipRoleKey: true,
    },
  });
  for (const row of centerRows) {
    if (!isCenterMembershipActive(row, centerToday)) {
      continue;
    }
    deptDivKeys.push(`center:${row.centerCode}`);
  }
  // #540 Phase 8 — manual-roster division facet keys. A scholar manually
  // rostered into a `source='manual'` division contributes the division's
  // facet bucket on their search document, so the division is filterable in
  // /people search before LDAP adoption (SPEC line 162; edge 13). When LDAP
  // later adopts the division (edge 15) the LDAP-derived
  // `${deptCode}--${divCode}` key (above) collides with this roster-derived
  // key and dedups naturally — see the `Array.from(new Set(...))` below.
  // `DivisionMembership` is unrelated to `CenterMembership`'s `center:`
  // prefix; division facet keys share the LDAP-side namespace.
  const divRosterRows = await client.divisionMembership.findMany({
    where: { cwid: s.cwid },
    select: { divisionCode: true },
  });
  if (divRosterRows.length > 0) {
    const divs = await client.division.findMany({
      where: {
        code: { in: divRosterRows.map((r) => r.divisionCode) },
        source: "manual",
      },
      select: { code: true, deptCode: true },
    });
    for (const d of divs) {
      deptDivKeys.push(`${d.deptCode}--${d.code}`);
    }
  }
  void divisionName; // retained for potential future enrichment

  // Issue #532 — leadership sidecar queries. #2542 contract A: sole source is
  // `OrgUnitRoleAssignment`, which the ED ETL writes immediately after every
  // `Department.chairCwid` / `Division.chiefCwid` write (ADR-002 Path B
  // prediction + the `field_override(leaderCwid)` precedence consult,
  // #2560) — so this yields the same authoritative chair / chief set the
  // now-retired columns did. The assignment carries no FK to `department` /
  // `division` (polymorphic on `entityId`), so the unit name is a second
  // batched lookup. The expected row count for any one scholar is 0 (almost
  // all), 1 (chairs / chiefs), or rarely >1 (cross-dept appointments).
  // Stored lowercased because the dept-template's `function_score` term
  // filter is matched against `query.trim().toLowerCase()` and the
  // classifier's `knownDepartments` set is itself lowercased.
  const [chairAssignments, chiefAssignments] = await Promise.all([
    client.orgUnitRoleAssignment.findMany({
      where: {
        cwid: s.cwid,
        entityType: "department",
        roleKey: { in: [DEPARTMENT_CHAIR_ROLE_KEY, DEPARTMENT_DIRECTOR_ROLE_KEY] },
      },
      select: { entityId: true },
    }),
    client.orgUnitRoleAssignment.findMany({
      where: { cwid: s.cwid, entityType: "division", roleKey: DIVISION_CHIEF_ROLE_KEY },
      select: { entityId: true },
    }),
  ]);
  const [chairedDepartments, chieffedDivisions] = await Promise.all([
    chairAssignments.length
      ? client.department.findMany({
          where: { code: { in: chairAssignments.map((a) => a.entityId) } },
          select: { name: true },
        })
      : Promise.resolve([]),
    chiefAssignments.length
      ? client.division.findMany({
          where: { code: { in: chiefAssignments.map((a) => a.entityId) } },
          select: { name: true },
        })
      : Promise.resolve([]),
  ]);
  const chairOf = chairedDepartments.map((d) => d.name.toLowerCase());
  const chiefOf = chieffedDivisions.map((d) => d.name.toLowerCase());
  const isChair = chairOf.length > 0;
  const isChief = chiefOf.length > 0;
  const leadershipField =
    isChair || isChief
      ? { leadership: { isChair, chairOf, isChief, chiefOf } }
      : {};

  // Issue #824 §4c — public method-family rollup (omit-on-empty). Only built
  // when a `gate` is passed (the ETL + the live reconciler, both with
  // `forceSensitive: true`); a gate-less call skips the query entirely so every
  // existing caller / test is byte-identical. Sidecar query mirrors the
  // `centerMembership` block above. Each family is filtered through the SAME
  // #800/#801 gate (`isFamilyPubliclyVisible`) the public Method pages use, then
  // its label and its exemplar-tool DISPLAY NAMES are collected into one deduped,
  // insertion-ordered set — so a method query matches on either the family name
  // or a representative tool. `exemplarTools` is a `Json` column: guard the
  // array shape, coerce each entry to a trimmed string, drop empties.
  let methodFamilyField: { methodFamily: string } | Record<string, never> = {};
  // #1119 — sibling rollup of the visible families' tool-USAGE snippets, indexed in
  // its own `methodContext` field so usage language is matchable (gated query-side
  // by SEARCH_PEOPLE_METHOD_CONTEXT). Built from the SAME gate + sidecar query.
  let methodContextField: { methodContext: string } | Record<string, never> = {};
  // Every tool name whose family (`scholar_tool.category`) is one of this scholar's VISIBLE
  // family labels, so a sensitive or suppressed family's tools never reach the index.
  let methodToolsField: { methodTools: string } | Record<string, never> = {};
  // #1366 — per-family distinct-publication count, keyed by the SAME trimmed
  // `familyLabel` the search reason carries (`evidence.family`), so the People
  // reason line can show "N of M publications" via an O(1) `_source` lookup (no
  // query-time round-trip — mirrors `meshSubtreeCounts`). `pmidCount` is the
  // C-reconciled distinct-pub count already on the row; read directly, never
  // re-aggregated. Gated-visible families only (same gate as `methodFamily`).
  const methodFamilyCounts: Record<string, number> = {};
  if (gate) {
    const famRows = await client.scholarFamily.findMany({
      where: { cwid: s.cwid },
      select: {
        supercategory: true,
        familyLabel: true,
        exemplarTools: true,
        exemplarContexts: true,
        pmidCount: true,
      },
    });
    const methodTerms = new Set<string>();
    const contextSnippets = new Set<string>();
    const visibleLabels = new Set<string>();
    for (const r of famRows) {
      if (!isFamilyPubliclyVisible(r.supercategory, r.familyLabel, gate)) continue;
      const label = r.familyLabel.trim();
      if (label) {
        methodTerms.add(label);
        visibleLabels.add(label);
        // Largest count wins if two gated rows share a label (defensive; the
        // (cwid, family_id) key makes collisions unlikely).
        if (r.pmidCount > 0 && r.pmidCount > (methodFamilyCounts[label] ?? 0))
          methodFamilyCounts[label] = r.pmidCount;
      }
      if (Array.isArray(r.exemplarTools)) {
        for (const t of r.exemplarTools) {
          const name = String(t).trim();
          if (name) methodTerms.add(name);
        }
      }
      // #1119 — collect the per-exemplar usage snippets (values of the JSON map).
      if (
        r.exemplarContexts &&
        typeof r.exemplarContexts === "object" &&
        !Array.isArray(r.exemplarContexts)
      ) {
        for (const v of Object.values(r.exemplarContexts as Record<string, unknown>)) {
          const snippet = typeof v === "string" ? v.trim() : "";
          if (snippet) contextSnippets.add(snippet);
        }
      }
    }
    if (methodTerms.size > 0) {
      methodFamilyField = { methodFamily: Array.from(methodTerms).join(" ") };
    }
    if (contextSnippets.size > 0) {
      methodContextField = { methodContext: Array.from(contextSnippets).join(" ") };
    }
    // The profile's Methods and Tools hide switch covers its tool list, so a hidden list
    // never lifts rank either.
    if (visibleLabels.size > 0 && !gate.hiddenMethodsCwids?.has(s.cwid)) {
      const toolRows = await client.scholarTool.findMany({
        where: { cwid: s.cwid, category: { in: [...visibleLabels] } },
        select: { toolName: true },
        orderBy: [{ pmidCount: "desc" }, { toolName: "asc" }],
        // ponytail: the table used to hold 30 tools a person; keep public search matching on
        // about what it did. Lift this only with search-eval evidence.
        take: METHOD_TOOLS_INDEXED,
      });
      const names = [...new Set(toolRows.map((t) => t.toolName.trim()).filter(Boolean))];
      if (names.length > 0) methodToolsField = { methodTools: names.join(" ") };
    }
  }

  return {
    cwid: s.cwid,
    slug: s.slug,
    preferredName: displayName,
    lastNameSort: extractLastNameSort(s.preferredName),
    // Append postnominal to fullName for search recall ("Curtis Cole MD"
    // matching), keep the constructed full form as a fallback.
    fullName: s.postnominal ? `${s.fullName}, ${s.postnominal}` : s.fullName,
    primaryTitle: s.primaryTitle,
    primaryDepartment: s.primaryDepartment,
    deptCode: s.deptCode,
    divCode: s.divCode,
    deptName,
    divisionName: s.division?.name ?? null,
    deptDivKey: Array.from(new Set(deptDivKeys)),
    nameSuggest: nameSuggestInputs,
    areasOfInterest: aoi,
    // CONTRACT A — top MeSH descriptor labels for the People-tab "TOPICS"
    // identity hint (gated query-side by SEARCH_PEOPLE_CONCEPT_HINT). OMIT-on-
    // empty: scholars with no MeSH on any visible pub write nothing for this
    // field, so `_source` consumers distinguish "no signal" from "[]".
    ...(topMeshTerms.length > 0 ? { topMeshTerms } : {}),
    // #2113 — was `s.overview` (the raw ETL column), ignoring a
    // field_override read-merge entirely: a scholar who cleared their bio
    // via /edit stayed indexed (and `overview^2`-boosted) forever. See
    // `effectiveOverview` above.
    overview: effectiveOverview,
    publicationTitles: titleParts.join(" "),
    publicationMesh: meshParts.join(" "),
    // Issue #310 — descriptor-UI rollup for the v3 topic-shape attribution
    // boost. OMIT-on-empty (mirrors the pub doc's `meshDescriptorUi`): scholars
    // with no surviving descriptor write nothing, so `_source` consumers and the
    // `terms` filter distinguish "no signal" from "[]".
    ...(publicationMeshUi.length > 0 ? { publicationMeshUi } : {}),
    ...(trial?.meshUi.length ? { trialMeshUi: trial.meshUi } : {}),
    ...(trial?.text ? { trialText: trial.text } : {}),
    ...(trial?.trials.length ? { trialMesh: trial.trials.map((ui) => ({ ui })) } : {}),
    // #1959 — source-only companion to the field above: the gate-dropped
    // ancestors of kept descriptors, so `alsoParent` can distinguish "the parent
    // tag is absent" from "the parent tag is below the min-evidence gate".
    // Never filtered or aggregated on. OMIT-on-empty.
    ...(publicationMeshUiBelowThreshold.length > 0 ? { publicationMeshUiBelowThreshold } : {}),
    // D-exact (search reason-from-doc) — per-concept distinct-pub counts the
    // People reason line reads at query time (O(1) lookup by resolved concept UI),
    // taking the publications-index reason agg off the search path. OMIT-on-empty
    // and absent unless the ETL passed the ancestor context.
    ...(meshSubtreeCounts ? { meshSubtreeCounts } : {}),
    // Issue #310 / SPEC §6.1.5 — indexed inputs to the topic-shape sparse-profile
    // soft decay (×0.7). The decay's thresholds (overview length > 200, ≥3 AOI
    // terms) aren't expressible against the analyzed `overview` / `areasOfInterest`
    // text at query time, so they're materialized here as integers the
    // function_score range filter reads directly. `aoiTermCount` is the count of
    // topic assignments (the "topic-assignment terms" §6.1.5 names), not a token
    // count of the joined string.
    overviewLength: effectiveOverview?.length ?? 0,
    aoiTermCount: s.topicAssignments.length,
    publicationAbstracts: abstractParts.join(" "),
    hasActiveGrants,
    // null = never probed / indeterminate → the hit keeps the live photo URL.
    hasHeadshot: s.hasHeadshot,
    piRoleEver,
    activePiGrantCount,
    isComplete,
    personType,
    publicationCount: kept,
    // #2238/#2239 — funding PROJECTS over the rows the profile Funding section
    // lists (shared `profileFundingRows` + `countGrantProjects`), so the card's
    // "N grants" equals the profile header. Was `s.grants.length`: raw award
    // rows, RePORTER excluded, suppression and `hideFunding` ignored.
    grantCount: countGrantProjects(
      profileFundingRows(s.grants, {
        hideFunding: fundingVisibility?.hideFundingCwids.has(s.cwid) ?? false,
        suppressedGrantIds: fundingVisibility?.suppressedGrantIds ?? NO_SUPPRESSED_GRANTS,
      }),
    ),
    mostRecentPubDate,
    // Issue #532 — leadership signal (OMIT-on-empty: scholars who are
    // neither chair nor chief write nothing for this field, mirroring
    // `publicationMeshUi` / `topicImpacts`).
    ...leadershipField,
    // Issue #824 §4c — public method-family rollup (OMIT-on-empty, gate-only).
    // Empty `{}` unless a gate was passed AND ≥1 overlay-visible family exists.
    ...methodFamilyField,
    // #1366 — per-family distinct-pub counts for the reason-line "N of M"
    // (OMIT-on-empty, gate-only). Keyed by the trimmed `familyLabel`.
    ...(Object.keys(methodFamilyCounts).length > 0 ? { methodFamilyCounts } : {}),
    // #1366 — per-parent-topic distinct-pub counts for the research-area
    // reason-line "N of M" (OMIT-on-empty). Keyed by parent-topic slug.
    ...(areaCounts ? { areaCounts } : {}),
    // #1119 — public method-family tool-USAGE snippets (OMIT-on-empty, gate-only).
    ...methodContextField,
    ...methodToolsField,
    // POPS clinical fields (OMIT-on-empty: scholars with no POPS data write
    // nothing for any of these fields, so `_source` consumers distinguish
    // "no clinical data" from "[]"). All three are populated by the etl/pops
    // step; the query-time boost and clinical:exact evidence are gated behind
    // SEARCH_PEOPLE_CLINICAL_FN, so indexing these fields is inert until that
    // flag is on and a people reindex has landed.
    ...(clinicalSpecialties.length > 0 ? { clinicalSpecialties } : {}),
    ...(clinicalExpertise.length > 0 ? { clinicalExpertise } : {}),
    ...(clinicalBoardSet.length > 0 ? { clinicalBoardSet } : {}),
    // #1836 — disease-anchor tree numbers (keyword, for the query `terms`
    // subsumption boost) + the per-specialty anchor rows (_source-only, for the
    // evidence label). OMIT-on-empty, gated query-side by
    // SEARCH_PEOPLE_CLINICAL_MESH_ANCHOR; inert until that flag is on and a
    // people reindex has landed.
    ...(clinicalAnchorResult.tree.length > 0
      ? { clinicalSpecialtyMeshTree: clinicalAnchorResult.tree }
      : {}),
    ...(clinicalAnchorResult.anchors.length > 0
      ? { clinicalAnchors: clinicalAnchorResult.anchors }
      : {}),
    // #1367 Gap 1 — the clinical evidence line's "eligible" pool: the
    // scholar's count of visible pubs carrying ANY MeSH descriptor at all.
    // OMIT-on-zero, and absent entirely unless the ETL passed the ancestor
    // context (same degradation as `meshSubtreeCounts`).
    ...(meshTaggedPubCountFinal !== null
      ? { meshTaggedPubCount: meshTaggedPubCountFinal }
      : {}),
    // #1367 Gap 1 — per-specialty on-topic distinct-pub counts (_source-only,
    // `enabled: false` — never queried/aggregated, same as `areaCounts` /
    // `meshSubtreeCounts`) for the clinical evidence line's "N of M eligible
    // publications" display. OMIT-on-empty.
    ...(clinicalOnTopicCounts ? { clinicalOnTopicCounts } : {}),
    // #2300 — direct copy of `Scholar.hasClinicalProfile` (ED-LDAP-derived,
    // non-nullable, `@default(false)`), for the `isClinical` facet. Always a
    // plain boolean, no omit-on-empty (mirrors `hasActiveGrants` / `isComplete`
    // above, not the sparse-signal fields).
    isClinical: s.hasClinicalProfile,
    // #2300 — direct copy of `Scholar.professorialRank` (ASMS-authoritative,
    // see `lib/faculty-rank.ts`'s `deriveProfessorialRank`), for the
    // `professorialRank` facet. Nullable on non-faculty / un-backfilled rows —
    // OMIT-on-empty (mirrors `leadership` / `methodFamily` above), so
    // `_source` consumers and the `exists` filter distinguish "no rank" from
    // an empty string.
    ...(s.professorialRank ? { professorialRank: s.professorialRank } : {}),
    // Institution facet — direct copy of `Scholar.primaryOrgCode` (ED
    // `weillCornellEduPrimaryOrganization`). NULL pre-backfill and on rows ED
    // carries no faculty-tagged value for — OMIT-on-empty (same as
    // `professorialRank` above), so a null row simply has no facet bucket.
    ...(s.primaryOrgCode ? { primaryOrgCode: s.primaryOrgCode } : {}),
    // Research type facet — omit-on-empty, like `professorialRank`.
    ...(researchTypes.length > 0 ? { researchType: researchTypes } : {}),
    // Splits the research type facet into physician / non-physician children.
    // Always a plain boolean (like `isClinical`), so both sides count.
    isPhysician: isPhysicianFrom(s),
    // #2300 — "Early Stage Investigator" in every human-facing surface (facet
    // label / chip / tooltip); `esiEligible` is the pre-existing internal
    // code name (`lib/api/match-researchers.ts`) and is kept as-is here. See
    // the `esiEligibleByCwid` parameter doc above for the omit/default
    // contract: present (true or false) for every scholar once the ETL passes
    // the map, omitted entirely for any caller that doesn't.
    ...(esiEligibleByCwid
      ? { esiEligible: esiEligibleByCwid.get(s.cwid) ?? false }
      : {}),
  };
}

/**
 * Issue #254 §10 — global output-bucket classifier for the autocomplete §6
 * primary tiebreak. Buckets a scholar's displayed `publicationCount` into
 * `pubCountBucket ∈ {0..4}`:
 *
 *   - 0    — zero displayed publications
 *   - 1..4 — quartiles of the *nonzero* population (4 = most prolific)
 *
 * Quartiling the nonzero population (not the whole corpus) keeps the large
 * mass of zero / low-output scholars from collapsing all four cut points into
 * a single bucket. The value bucketed is the same `publicationCount` already on
 * the people doc (`= kept`, the post-suppression displayed count), so the
 * bucket can never disagree with the count the user sees.
 *
 * `buildPeopleDoc` cannot set this itself — the bucket needs the whole
 * distribution — so the ETL builds every doc, then calls this once and stamps
 * `bucketOf(doc.publicationCount)` on each (`etl/search-index/index.ts`).
 *
 * Pure: same `counts` → same thresholds + classifier. Thresholds are recomputed
 * per index build, so ordering is deterministic per build (all §6 requires).
 */
export function computePubCountBuckets(counts: number[]): {
  /** Q1/Q2/Q3 cut points over the sorted nonzero population. */
  thresholds: [number, number, number];
  bucketOf: (n: number) => 0 | 1 | 2 | 3 | 4;
} {
  const nonzero = counts.filter((c) => c > 0).sort((a, b) => a - b);
  const n = nonzero.length;
  if (n === 0) {
    // No nonzero scholars in the corpus (degenerate / empty index): keep zeros
    // at 0; any positive count tops out rather than throwing.
    return { thresholds: [0, 0, 0], bucketOf: (v) => (v > 0 ? 4 : 0) };
  }
  // Quarter-boundary thresholds: `at(k)` is the count at the end of quarter k
  // of the sorted nonzero population, so `v <= t_k` partitions counts into
  // contiguous, (near-)equal quarters. Equal-value runs that straddle a
  // boundary fall to the lower bucket — you can't split tied counts. Indices
  // are clamped so single-element / tiny populations don't underflow.
  const at = (k: number) =>
    nonzero[Math.min(n - 1, Math.max(0, Math.floor((k * n) / 4) - 1))]!;
  const t1 = at(1);
  const t2 = at(2);
  const t3 = at(3);
  const bucketOf = (v: number): 0 | 1 | 2 | 3 | 4 => {
    if (v <= 0) return 0;
    if (v <= t1) return 1;
    if (v <= t2) return 2;
    if (v <= t3) return 3;
    return 4;
  };
  return { thresholds: [t1, t2, t3], bucketOf };
}
