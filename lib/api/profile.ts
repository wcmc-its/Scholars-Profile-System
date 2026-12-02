/**
 * Profile-page data assembly. Reads scholar + relations + publications and
 * computes the ranking formulas from `lib/ranking.ts`.
 *
 * Pure-function handler (production-extractable per Q1' refinement). The
 * profile page server component imports this directly for ISR; the equivalent
 * external API endpoint would call the same function.
 */
import { policyCitationBadgesOn, toPolicyRollup, type PolicyRollup } from "@/lib/citations/policy-rollup";
import { trialCitationsModalOn } from "@/lib/citations/trials-patents";
import { loadProfileViceChairTitles } from "@/lib/api/unit-leadership-roles";
import { isUnitLeadershipEnabled } from "@/lib/edit/unit-leadership-flags";
import { alsoIn, type AlsoInLink } from "@/lib/edit/clip-repeats";
import { cache } from "react";
import { isHiddenTrialStatus } from "@/lib/clinical-trial-status";
import { prisma } from "@/lib/db";
import {
  CENTER_ENTITY_TYPE,
  CENTER_PROGRAM_ENTITY_TYPE,
  formatLeadershipTitle,
} from "@/lib/org-unit-roles";
import { buildPersonJsonLd } from "@/lib/seo/jsonld";
import {
  getEffectiveOverview,
  getProfileLinks,
  getSelectedHighlightPmids,
  isAuthorHidden,
  loadContributorSuppressions,
  loadEntitySuppressions,
  loadPublicationSuppressions,
  pickManualHighlights,
} from "@/lib/api/manual-layer";
import { isManualHighlightsEnabled } from "@/lib/edit/manual-highlights";
import { isProfileLinksEnabled, type ProfileLinks } from "@/lib/edit/profile-links";
import { isEmailReleaseGateEnabled } from "@/lib/profile/email-visibility-flags";
import { gateEmailForViewer } from "@/lib/profile/email-display-gate";
import { MAX_SELECTED_HIGHLIGHTS, SECTION_VISIBILITY_FIELDS } from "@/lib/edit/validators";
import { headshotUrl } from "@/lib/headshot";
import { canonicalizeSponsor } from "@/lib/sponsor-canonicalize";
import { coreProjectNum } from "@/lib/award-number";
import { profileFundingRows } from "@/lib/grants/project-count";
import { isFundingActive } from "@/lib/funding-active";
import { multiPiExternalIds } from "@/lib/funding-projection";
import { loadProjectSiblingRows } from "@/lib/api/project-siblings";
import { NEVER_DISPLAY_TYPES } from "@/lib/publication-types";
import { isPubliclyDisplayed, publicRoleWhere } from "@/lib/eligibility";
import { formatPublishedName } from "@/lib/postnominal";
import { resolveHiddenStudentCoauthorChips } from "@/lib/api/search-flags";
import {
  isMethodsLensEnabled,
  isMethodsLensSensitiveGateOn,
  isMethodsFamilyDefinitionsOn,
  isMethodsLensToolContextOn,
} from "@/lib/profile/methods-lens-flags";
import { familyOverlayKey } from "@/lib/api/methods-overlay";
import { getScholarCenterAffiliations, type ScholarCenterAffiliation } from "@/lib/api/centers";
import { isProfileCenterAffiliationEnabled } from "@/lib/profile/center-affiliation-flag";
import type { ProfileAppointmentEntry } from "@/lib/profile/profile-appointments";
import { shouldSuppressPreStart } from "@/lib/appointment-artifacts";
import { rankForSelectedHighlights, scorePublication, type ScoredPublication } from "@/lib/ranking";

// `isFundingActive` (issue #78, decision Q6) moved to the Prisma-free
// `@/lib/funding-active` so the profile, the funding search index, and the
// self-edit Funding panel share one definition. Re-exported here for the
// existing callers that import it from this module.
export { isFundingActive };

export type CoauthorChip = {
  cwid: string;
  slug: string;
  preferredName: string;
};

/** Issue #73 — back-end naming. UI maps these to "Topics" at the component
 *  boundary (heading, banner copy, help text). Source: MeSH keywords on the
 *  scholar's accepted publications, aggregated across `Publication.meshTerms`.
 *  `descriptorUi` is null for the rare label that didn't resolve to a
 *  `mesh.DescriptorUI` in reciterdb.
 */
export type ScholarKeyword = {
  descriptorUi: string | null;
  displayLabel: string;
  pubCount: number;
};

export type ProfileKeywords = {
  totalAcceptedPubs: number;
  keywords: ScholarKeyword[];
};

/** One row of the family-primary Methods lens (#799). Sourced from the
 *  `scholar_family` rollup; `exemplarTools` are resolved member-tool display
 *  names. `pubCount` is the per-scholar, C-tier-reconciled publication count. */
export type ScholarFamilyView = {
  familyId: string;
  familyLabel: string;
  supercategory: string;
  pubCount: number;
  exemplarTools: string[];
  /** #1119 — best per-exemplar-tool usage snippet, keyed by the SAME display name
   *  as `exemplarTools`. `{}` until the tools-a2-v3 rollup populates the column AND
   *  the METHODS_LENS_TOOL_CONTEXT flag is on (kept out of the cached payload until
   *  then, like `definition`). Plain extracted publication text; render as text. */
  exemplarContexts: Record<string, string>;
  /** #1158 — parallel per-exemplar-tool source PMID (digit string), keyed by the
   *  SAME display name as `exemplarContexts`. Lets the Methods provenance rail link
   *  a usage snippet to the publication it was extracted from. `{}` until the
   *  rollup populates the `exemplar_context_pmids` column AND the
   *  METHODS_LENS_TOOL_CONTEXT flag is on (kept out of the cached payload until
   *  then, exactly like `exemplarContexts`). A missing key = "no source link".
   *  Optional on the type for back-compat: a pre-#1158 client payload (and the
   *  reveal route, if it predates this) may omit it — `toScholarFamilyView` ALWAYS
   *  emits a concrete map (`{}` or the coerced pmids), so it is never `undefined`
   *  at runtime from this loader; consumers should still defend with `?? {}`. */
  exemplarContextPmids?: Record<string, string>;
  /** #819 — distinct member PMIDs (digit strings) backing the click-to-filter.
   *  `len === pubCount` upstream (ReciterAI#175); `[]` on a pre-#175 rollup. */
  pmids: string[];
  /** #879 — generated capability gloss for the family (passthrough, render-only).
   *  `null` until the tools-a2-v3 rollup populates it. NEVER fed back into any
   *  LLM/embedding/retrieval — the overview generator reads its own projection. */
  definition: string | null;
  /** #879 — "generated" | null; gates the "AI-generated" disclaimer in the UI. */
  definitionSource: string | null;
};

/** Publication types excluded from the Topics section's per-keyword counts.
 *  Issue #63 — same set is now also the read-path filter on the authorships
 *  query, so the keyword-count guard is belt-and-braces. */
const TOPIC_EXCLUDED_PUBLICATION_TYPES = new Set<string>(NEVER_DISPLAY_TYPES);

type RawMeshTerm = { ui?: string | null; label?: string | null };

/** @internal Exported for unit tests. */
export function normalizeMeshTerms(raw: unknown): Array<{ ui: string | null; label: string }> {
  if (!Array.isArray(raw)) return [];
  const out: Array<{ ui: string | null; label: string }> = [];
  for (const term of raw as RawMeshTerm[]) {
    if (!term || typeof term !== "object") continue;
    const label = typeof term.label === "string" ? term.label : null;
    if (!label) continue;
    const ui = typeof term.ui === "string" && term.ui.length > 0 ? term.ui : null;
    out.push({ ui, label });
  }
  return out;
}

/** @internal Exported for unit tests. */
export function aggregateKeywords(
  publications: ReadonlyArray<{
    publicationType: string | null;
    publication: { meshTerms: unknown };
  }>,
): ProfileKeywords {
  type Bucket = { descriptorUi: string | null; displayLabel: string; pubCount: number };
  const byKey = new Map<string, Bucket>();
  let totalAcceptedPubs = 0;

  for (const p of publications) {
    if (p.publicationType && TOPIC_EXCLUDED_PUBLICATION_TYPES.has(p.publicationType)) continue;
    totalAcceptedPubs += 1;
    const raw = p.publication.meshTerms;
    if (!Array.isArray(raw)) continue;
    // Dedupe terms within a single pub so a malformed double-entry doesn't
    // double-count toward pubCount.
    const seenKeysOnThisPub = new Set<string>();
    for (const term of raw as RawMeshTerm[]) {
      if (!term || typeof term !== "object") continue;
      const ui = typeof term.ui === "string" && term.ui.length > 0 ? term.ui : null;
      const label = typeof term.label === "string" ? term.label : null;
      if (!label) continue;
      const key = ui ?? `__nolabel:${label}`;
      if (seenKeysOnThisPub.has(key)) continue;
      seenKeysOnThisPub.add(key);
      const bucket = byKey.get(key);
      if (bucket) {
        bucket.pubCount += 1;
      } else {
        byKey.set(key, { descriptorUi: ui, displayLabel: label, pubCount: 1 });
      }
    }
  }

  const keywords = Array.from(byKey.values()).sort((a, b) => {
    if (b.pubCount !== a.pubCount) return b.pubCount - a.pubCount;
    return a.displayLabel.localeCompare(b.displayLabel);
  });
  return { totalAcceptedPubs, keywords };
}

// The stable composite overlay key (`${supercategory}::${familyLabel}`) now lives
// in `lib/api/methods-overlay.ts`, shared with the cross-scholar Method pages so
// the per-profile lens and the standalone pages apply ONE suppression/sensitivity
// implementation. Imported above; behavior here is unchanged.

/** Coerce a nullable Json column into a plain `Record<string, string>`, dropping
 *  non-string values and own-prototype keys. #1119 `exemplar_contexts` shape. */
function coerceStringRecord(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "string" && v.length > 0) out[k] = v;
  }
  return out;
}

function toScholarFamilyView(
  r: {
    familyId: string;
    familyLabel: string;
    supercategory: string;
    pmidCount: number;
    exemplarTools: unknown;
    exemplarContexts: unknown;
    exemplarContextPmids: unknown;
    pmids: unknown;
    definition: string | null;
    definitionSource: string | null;
  },
  // #879 — when the flag is off, drop the definition from the view ENTIRELY. The
  // public profile payload is CloudFront-cached, so a client-side render gate would
  // still bake the copy into the cache; nulling it here keeps it out of the payload
  // until the flag flips (mirrors getFamily reading it only under the same gate).
  includeDefinition: boolean,
  // #1119 — same reasoning for the tool-usage snippets: drop them from the cached
  // payload entirely unless METHODS_LENS_TOOL_CONTEXT is on.
  includeToolContext: boolean,
): ScholarFamilyView {
  return {
    familyId: r.familyId,
    familyLabel: r.familyLabel,
    supercategory: r.supercategory,
    pubCount: r.pmidCount,
    exemplarTools: Array.isArray(r.exemplarTools) ? (r.exemplarTools as string[]) : [],
    // #1119 — keyed by display name; coerce defensively (nullable Json column).
    exemplarContexts: includeToolContext ? coerceStringRecord(r.exemplarContexts) : {},
    // #1158 — parallel pmid map (same key, same gate). NULL/non-object → {}.
    exemplarContextPmids: includeToolContext ? coerceStringRecord(r.exemplarContextPmids) : {},
    // Coerce defensively: the column is nullable (pre-#175 rollup) and Json.
    pmids: Array.isArray(r.pmids) ? (r.pmids as unknown[]).map(String) : [],
    // #879 — render-only passthrough; null until the tools-a2-v3 rollup lands AND
    // the METHODS_LENS_FAMILY_DEFINITIONS flag is on.
    definition: includeDefinition ? r.definition : null,
    definitionSource: includeDefinition ? r.definitionSource : null,
  };
}

/**
 * Partition a scholar's method families (#799) into the PUBLIC set — what the
 * CloudFront-cached profile payload may carry — and the #801 SENSITIVE set,
 * which only the scholar + admins may see (via the cookie-forwarding reveal
 * route, never the cached payload). Both newest-first by publication count.
 *
 *   - #800 suppression is applied ALWAYS, to BOTH sets (generic families are
 *     never shown to anyone).
 *   - #801 sensitivity partitions only when `METHODS_LENS_SENSITIVE_GATE=on`;
 *     with the gate off every (non-suppressed) family is public and sensitive
 *     is []. Both overlays key on the stable (supercategory, family_label).
 *   - Returns empty sets when the lens is disabled (the master render gate).
 */
async function partitionScholarFamilies(
  cwid: string,
): Promise<{ publicFamilies: ScholarFamilyView[]; sensitiveFamilies: ScholarFamilyView[] }> {
  if (!isMethodsLensEnabled()) return { publicFamilies: [], sensitiveFamilies: [] };

  // #879 — gate the generated definition out of the (cached) payload unless on.
  const defsOn = isMethodsFamilyDefinitionsOn();
  // #1119 — gate the tool-usage snippets out of the (cached) payload unless on.
  const ctxOn = isMethodsLensToolContextOn();

  const rows = await prisma.scholarFamily.findMany({
    where: { cwid },
    orderBy: [{ pmidCount: "desc" }, { familyId: "asc" }],
    select: {
      familyId: true,
      familyLabel: true,
      supercategory: true,
      pmidCount: true,
      exemplarTools: true,
      exemplarContexts: true,
      exemplarContextPmids: true,
      pmids: true,
      definition: true,
      definitionSource: true,
    },
  });
  if (rows.length === 0) return { publicFamilies: [], sensitiveFamilies: [] };

  const suppression = await prisma.familySuppressionOverlay.findMany({
    select: { supercategory: true, familyLabel: true },
  });
  const suppressed = new Set(
    suppression.map((o) => familyOverlayKey(o.supercategory, o.familyLabel)),
  );
  const visible = rows.filter(
    (r) => !suppressed.has(familyOverlayKey(r.supercategory, r.familyLabel)),
  );

  if (!isMethodsLensSensitiveGateOn()) {
    return {
      publicFamilies: visible.map((r) => toScholarFamilyView(r, defsOn, ctxOn)),
      sensitiveFamilies: [],
    };
  }

  const sensitivity = await prisma.familySensitivityOverlay.findMany({
    select: { supercategory: true, familyLabel: true },
  });
  const sensitiveKeys = new Set(
    sensitivity.map((o) => familyOverlayKey(o.supercategory, o.familyLabel)),
  );
  const publicFamilies: ScholarFamilyView[] = [];
  const sensitiveFamilies: ScholarFamilyView[] = [];
  for (const r of visible) {
    (sensitiveKeys.has(familyOverlayKey(r.supercategory, r.familyLabel))
      ? sensitiveFamilies
      : publicFamilies
    ).push(toScholarFamilyView(r, defsOn, ctxOn));
  }
  return { publicFamilies, sensitiveFamilies };
}

/** PUBLIC method families for the (CloudFront-cached) profile payload (#799).
 *  #800-suppressed and #801-gated families are excluded; [] when the lens flag
 *  is off (the master render gate), so no SEO/JSON side channel can leak.
 *  @internal Exported for the #879 definition flag-gate unit test. */
export async function loadScholarFamilies(cwid: string): Promise<ScholarFamilyView[]> {
  return (await partitionScholarFamilies(cwid)).publicFamilies;
}

/** #801 — the AUDIENCE-GATED method families a scholar/admin may see but the
 *  public may not. Served ONLY by the cookie-forwarding reveal route
 *  (/api/edit/methods-sensitive/[cwid]) after an owner/superuser authorization
 *  check; [] unless `METHODS_LENS_SENSITIVE_GATE=on`. */
export async function loadSensitiveScholarFamilies(cwid: string): Promise<ScholarFamilyView[]> {
  return (await partitionScholarFamilies(cwid)).sensitiveFamilies;
}

/**
 * email-visibility-spec § Cache-safety — the cache-unsafe reveal of a scholar's
 * email for the /api/profile/[cwid]/contact-email endpoint. Returns the raw email
 * + release audience (the endpoint applies table A against the resolved
 * internal-viewer signal); `null` for an unknown, soft-deleted, inactive or
 * #536-hidden scholar.
 *
 * #2269 — the route is NOT SSO-gated (`middleware.ts` does not match
 * `/api/profile/*`), so this loader is the access control and needs the same
 * two-layer carve as the other public per-CWID endpoints (#2257). `deletedAt`
 * alone is inert against the prod data shape: the ED ETL soft-deletes
 * `affiliate_alumni` but has no equivalent pass for doctoral students, so 690
 * prod rows carry a bare `doctoral_student` with `deleted_at IS NULL` — and
 * their `email` / `email_visibility` columns are populated by the same upsert
 * used for faculty. Hidden and nonexistent both return `null`, so the endpoint
 * is not an existence oracle.
 *
 * `status: "active"` matches the profile-page loader this backs. Without it a
 * scholar whose profile page 404s on status still had their email revealed here,
 * which is the whole failure mode the route-is-not-SSO-gated note above is about.
 */
export async function loadScholarContactEmail(
  cwid: string,
): Promise<{ email: string | null; emailVisibility: string | null } | null> {
  const scholar = await prisma.scholar.findFirst({
    where: { cwid, deletedAt: null, status: "active", ...publicRoleWhere() },
    select: { email: true, emailVisibility: true, deletedAt: true, roleCategory: true },
  });
  if (!scholar || scholar.deletedAt) return null;
  // Fail-closed on the RAW column: `publicRoleWhere()` is a denylist that cannot
  // express the `doctoral_student*` prefix, so an out-of-band suffix passes it.
  if (!isPubliclyDisplayed(scholar.roleCategory)) return null;
  return { email: scholar.email, emailVisibility: scholar.emailVisibility };
}

export type ProfilePublication = ScoredPublication<{
  pmid: string;
  title: string;
  /** Full PubMed-style author list including externals (from analysis_summary_article). */
  authorsString: string | null;
  journal: string | null;
  year: number | null;
  publicationType: string | null;
  /** Display-only — Variant B ranking does not consume citation count. */
  citationCount: number;
  /** ReCiterAI per-scholar publication score (D-08); 0 for pre-2020 papers (D-15). */
  reciteraiImpact: number;
  dateAddedToEntrez: Date | null;
  doi: string | null;
  pmcid: string | null;
  pubmedUrl: string | null;
  /** #1567 — eCommons institutional-repository handle URL, or null when this
   *  publication is not deposited there. Rendered as an "eCommons" linkout after
   *  DOI in the meta row. */
  ecommonsLink: string | null;
  /** `isCo`: credited as first or last without holding that byline position. */
  authorship: { isFirst: boolean; isLast: boolean; isPenultimate: boolean; isCo?: boolean };
  isConfirmed: boolean;
  /** MeSH keywords on this publication, used by the profile Topics filter
   *  (#73). Same `{ui, label}` shape as `Publication.meshTerms`; empty when
   *  the row had no keywords in reciterdb. `ui` is null for the rare
   *  unresolved label. */
  meshTerms: Array<{ ui: string | null; label: string }>;
  /** Whether `Publication.abstract` is populated (#288 PR-A) — common false
   *  for older papers and non-research types. #1537: a boolean, not the text;
   *  hundreds of full abstracts were serialized into the RSC/client payload
   *  despite rendering collapsed. The meta row fetches the gated text from
   *  `/api/publications/[pmid]` on first open (`lazyAbstract`). */
  hasAbstract: boolean;
  /** Guideline and policy citations, for the row badges. Absent when
   *  `POLICY_CITATION_BADGES` is off or nothing of the kind cites the paper. */
  policy?: PolicyRollup;
  /** Active WCM scholars (incl. the profile owner) who are confirmed authors
   *  on this publication. Chip-row shape matching the topic/search surfaces. */
  wcmAuthors: Array<{
    name: string;
    cwid: string;
    slug: string;
    identityImageEndpoint: string;
    isFirst: boolean;
    isLast: boolean;
    position: number;
    /** #536 — co-author chip link suppression for hidden roles. */
    roleCategory: string | null;
  }>;
}>;

/** Issue #1760 — the controlled honor category, mirroring the Prisma
 *  `HonorCategory` enum. The declaration order here IS the profile's group
 *  order, so keep it in step with the schema's enum order. */
export type HonorCategory =
  | "ACADEMY_MEMBERSHIP"
  | "INVESTIGATORSHIP"
  | "PRIZE"
  | "OTHER";

/** Issue #1760 — one honor as carried in the profile payload.
 *
 *  `status` and `showOnProfile` are deliberately NOT carried. The display gate
 *  is applied in the loader query (see `honors` in `getScholarFullProfileBySlug`),
 *  so every row that reaches this type has already passed it. Carrying the flags
 *  would imply a render-time decision that no longer exists — and would invite a
 *  future view-side filter to become the thing standing between a `pending`
 *  roster row and the public page. */
export type HonorEntry = {
  category: HonorCategory;
  /** Free text: "Member", "Fellow", "Lasker Award". */
  name: string;
  /** The conferring body, free text — no controlled vocabulary. */
  organization: string;
  /** Election/award year; null when unknown, and omitted at render rather than
   *  guessed. */
  year: number | null;
};

/**
 * Issue #1760 — order payload honors for the profile section.
 *
 * Rows are year DESC with unknown years last — an honor whose year we don't have
 * is not a year-zero honor, so it sorts to the end rather than the top. Ties keep
 * the loader's order (name asc), so the render is stable.
 *
 * The sort is explicit here rather than delegated to the query because MySQL's
 * null placement under `ORDER BY ... DESC` is a DB behaviour no unit test in this
 * repo can observe, and the profile UI cannot be rendered locally against real
 * data. `[]` in ⇒ `[]` out, so a caller that gets `[]` renders no section.
 *
 * `category` deliberately does NOT reach the render: the row already names its
 * conferring body, so a "Academy memberships" heading over "National Academy of
 * Medicine" only restates it. The enum still drives /edit and the Phase 3 roster
 * feed — it is a curation concept, not a reader-facing one.
 *
 * Pure and DB-free: this decides ORDER, never visibility. Visibility is gated in
 * the loader query — by the time a row is here, it has already earned its place.
 */
export function sortHonors(honors: ReadonlyArray<HonorEntry>): HonorEntry[] {
  // Copy before sorting — `sort` is in-place and the payload array is not ours.
  return [...honors].sort((a, b) => {
    if (a.year === b.year) return 0;
    if (a.year === null) return 1;
    if (b.year === null) return -1;
    return b.year - a.year;
  });
}

export type ProfilePayload = {
  cwid: string;
  slug: string;
  preferredName: string;
  /** #536 — role category of the profile owner. The `/scholars/[slug]` route
   *  404s when this is a hidden identity class (doctoral student); also lets
   *  callers reason about display eligibility. */
  roleCategory: string | null;
  /** Postnominal degree string from LDAP `weillCornellEduDegree`, e.g. "MD".
   *  Null when absent. Combine with preferredName via `publishedName` for
   *  display surfaces. */
  postnominal: string | null;
  /** preferredName with postnominal appended ("Alina Serrano, MD") when present.
   *  Single source of truth for any UI that renders a scholar's published
   *  name (profile H1, author chips, search results, etc.).
   *
   *  Built by `formatPublishedName` (#2599), NOT by raw concatenation, so this
   *  field carries #201's normalization ("Doctor of Philosophy" → "PhD") and the
   *  enrolled-doctoral-student suppression. It feeds the WCM CV export's signature
   *  block and PI line (`lib/edit/cv-export.ts`) via `POST /api/edit/cv`, which
   *  applies no role carve of its own — see the call site. */
  publishedName: string;
  fullName: string;
  primaryTitle: string | null;
  primaryDepartment: string | null;
  /** #684 — slug of the scholar's primary Department (from the deptCode
   *  relation), or null when no Department row joins. The sidebar links the
   *  `primaryDepartment` display label to `/departments/<slug>` when present,
   *  strengthening the on-site profile↔department link graph. */
  departmentSlug: string | null;
  /** Curated official department name from the Department relation (e.g.
   *  "Samuel J. Wood Library"). NULL when the dept has no curated override or
   *  no joined Department row — the sidebar then falls back to
   *  `primaryDepartment`. Resolved via lib/org-unit-names.ts:officialUnitName
   *  conceptually, but precomputed here so the view stays presentational. */
  departmentOfficialName: string | null;
  /** Bare ED `weillCornellEduPrimaryOrganization` code (`HSS`, `MSKCC`, `WCMC`;
   *  null until the ED ETL writes it). The sidebar renders it through
   *  `visibleInstitutionName` — absence-as-default, so WCMC and null show
   *  nothing. */
  primaryOrgCode: string | null;
  /** Issue #167 — division name when the scholar has a populated divCode
   *  AND the joined division name is not "Administration" (an admin-style
   *  level2 unit that should not be surfaced as a research/clinical
   *  division). Used by the sidebar to render "<Division> (<Department>)"
   *  when present, falling back to department-only when null. */
  division: string | null;
  /** #1266 — formatted leadership-role lines (Chair / Chief / Center Director /
   *  Program Leader), in that order; empty when the scholar holds none. Sourced
   *  entirely from `OrgUnitRoleAssignment` rows (#2542 contract A retired the
   *  `Department.chairCwid` / `Division.chiefCwid` / `Center.directorCwid`
   *  fallbacks; #2558 retired a per-program leader table the same way) and
   *  rendered beneath `primaryTitle`. Center and program lines are curated
   *  and sparse, so they appear only where curation exists. */
  leadershipTitles: string[];
  email: string | null;
  /** email-visibility-spec § Cache-safety. True when PROFILE_EMAIL_RELEASE_GATE
   *  is on and the scholar has an email that was WITHHELD from `email` above
   *  because it is not `public` (i.e. `institution` or `none`). The Contact card
   *  mounts the uncacheable client reveal island, which fetches
   *  /api/profile/[cwid]/contact-email and shows the address to internal viewers
   *  only. Never carries the address itself. False when the gate is off, the
   *  email is `public` (already baked), or there is no email. */
  contactEmailRevealable: boolean;
  identityImageEndpoint: string;
  /** Derived in ED ETL — true when LDAP carries a clinical or NYP-credentialed
   *  signal. Drives whether the "Clinical profile →" link renders in the
   *  Contact card (absence-as-default per design spec v1.7.1). */
  hasClinicalProfile: boolean;
  /** Issue #165 — canonical per-scholar weillcornell.org URL from the ED
   *  `labeledURI;pops` attribute (e.g. "https://weillcornell.org/matthewfink").
   *  When present, the sidebar links here directly; when null and
   *  `hasClinicalProfile` is true, falls back to a surname-search URL. */
  clinicalProfileUrl: string | null;
  /** Issue #171 — bare 19-char ORCID iD (e.g. "0000-0002-1825-0097"), or
   *  null when the scholar has no Identity record or the Identity record's
   *  orcid is null. Sourced by etl/identity. Used by lib/seo/jsonld to
   *  append an https://orcid.org/<id> URL to Person.sameAs. */
  orcid: string | null;
  /** ADR-016 D3 — `orcid` was proved by the scholar signing in to ORCID; the
   *  only state that earns ORCID's iD icon on the profile. */
  orcidAuthenticated?: boolean;
  /** ADR-016 D3 — show the ORCID link on the profile: authenticated AND the
   *  scholar opted in (`showOrcid`). JSON-LD `sameAs` is unaffected. */
  orcidShown?: boolean;
  /** #2699 — faculty-entered external profile links (`field_override('profileLinks')`),
   *  `{ platform: canonical https URL }`. Rendered in the Contact card and pushed
   *  into JSON-LD `sameAs`. `{}` when none or `SELF_EDIT_PROFILE_LINKS` is off. */
  profileLinks: ProfileLinks;
  overview: string | null;
  appointments: Array<{
    title: string;
    organization: string;
    startDate: string | null;
    endDate: string | null;
    isPrimary: boolean;
    isInterim: boolean;
    isActive: boolean;
    source: string;
  }>;
  /** Issue #1323 — REVEALED historical (`ED-HISTORICAL`) appointments only:
   *  rows whose `showOnProfile` is true. Hidden historical rows are excluded
   *  entirely so this cache-shared payload stays viewer-independent. Sorted by
   *  end date descending (most recent first; nulls last). */
  pastAppointments: Array<{
    title: string;
    organization: string;
    startDate: string | null;
    endDate: string | null;
    isPrimary: boolean;
  }>;
  /** Issue #1568 — self-asserted appointments the scholar (or a curator) entered
   *  on `/edit`: internal WCM roles the ED feed omits, and current/historical
   *  positions at other institutions. A SEPARATE store from `appointments` above
   *  (the ETL never touches it), and PROFILE-ONLY — carried here so the profile
   *  view can group them by category, and read by no other serializer. Every
   *  row is carried (hidden ones included); `groupProfileAppointments` applies
   *  the `showOnProfile` gate + the category split at render. */
  profileAppointments: ProfileAppointmentEntry[];
  /** Issue #1760 — curator-/self-entered honors and distinctions, entered on
   *  `/edit`. PROFILE-ONLY, like `profileAppointments`: no department rollup and
   *  no search facet read this (deliberate later increments), so the trust
   *  boundary stays structural — those serializers never touch the table.
   *
   *  THE GATE — unlike `profileAppointments` above, which carries hidden rows and
   *  filters at render, an honor is gated in the QUERY: only `status = published`
   *  AND `showOnProfile = true` rows are read at all. The Phase 3 roster feed
   *  writes `pending` rows for a human to confirm, and an unconfirmed row must
   *  never reach the client — so the filter lives where forgetting it is
   *  impossible rather than merely unlikely. Ordering (year DESC) is applied at
   *  render; see `sortHonors` below. */
  honors: HonorEntry[];
  educations: Array<{
    degree: string;
    institution: string;
    year: number | null;
    field: string | null;
  }>;
  /** Postgraduate training (residency / fellowship / internship / postdoc) from
   *  ASMS. Same section gates as `educations`: `hideEducation` drops it,
   *  `hideEducationYears` drops its years on the public path. */
  trainings: Array<{
    type: string;
    institution: string;
    specialty: string | null;
    yearFrom: number | null;
    yearTo: number | null;
  }>;
  grants: Array<{
    title: string;
    role: string;
    funder: string;
    /** "InfoEd" (WCM-administered) | "RePORTER" (NIH RePORTER backfill, #1307). */
    source: string;
    startDate: string;
    endDate: string;
    isActive: boolean;
    /** Sponsor-issued award number (e.g. "R01 AG067497"); null when not provided. */
    awardNumber: string | null;
    /** Issue #78 — InfoEd `program_type` (Grant, Contract with funding,
     *  Fellowship, Career, Training, BioPharma Alliance Agreement, Equipment). */
    programType: string;
    /** Issue #78 F6 — original source of funds. Canonical short name when
     *  the raw sponsor maps to lib/sponsor-lookup; raw form populated on
     *  primeSponsorRaw. */
    primeSponsor: string | null;
    primeSponsorRaw: string | null;
    /** Issue #78 F6 — institution that issued the subaward to WCM. */
    directSponsor: string | null;
    directSponsorRaw: string | null;
    /** Issue #78 F2 — derived from award number (NIH only; null otherwise). */
    mechanism: string | null;
    nihIc: string | null;
    /** Issue #78 F6 — true when direct sponsor differs from prime. */
    isSubaward: boolean;
    /** True when the FUNDING PROJECT this row belongs to has ≥2 distinct WCM
     *  cwids in `PI_ROLES` — i.e. an NIH multiple-PI award. A project-level fact,
     *  not a per-row one: it exists only to relabel the CONTACT PI
     *  (`PI` / `PI-Subaward`) as MPI, since a `Co-PI` row is InfoEd's non-contact
     *  PD/PI and already reads MPI from the role alone (lib/funding-roles.ts).
     *
     *  Computed over the same project key the funding index uses —
     *  `coreProjectNum(awardNumber) ?? accountNumber`, via `groupGrantsByProject`
     *  — so the profile and `/search?type=funding` cannot disagree about which
     *  award is multi-PI. False when the row's `externalId` isn't an InfoEd id
     *  (the funding index drops those projects too). */
    isMultiPi: boolean;
    /** Issue #85/#86 — RePORTER core_project_num parsed from awardNumber.
     *  Used by the UI to group renewal-year rows of the same core grant
     *  into a single displayed entry. Null for non-NIH grants. */
    coreProjectNum: string | null;
    /** Issue #85/#86 — RePORTER application ID (most recent FY's award).
     *  Drives outbound RePORTER deep links. Null for non-NIH or unmatched. */
    applId: number | null;
    /** Issue #85/#86 — RePORTER project abstract. Null for non-NIH or
     *  unmatched grants. */
    abstract: string | null;
    /** Issue #92 — origin of the abstract: 'reporter' | 'nsf' | 'pcori'
     *  | 'cdmrp' | 'gates'. Null when no abstract is populated. */
    abstractSource: string | null;
    /** Issue #85/#86 — pub-grant linkages for this grant from
     *  reciterdb.grant_provenance via the grant_publication bridge.
     *  Sorted by year desc → citation count desc. */
    publications: Array<{
      pmid: string;
      title: string;
      journal: string | null;
      year: number | null;
      citationCount: number;
      /** True when RePORTER confirmed this linkage. */
      sourceReporter: boolean;
      /** True when reciterdb (PubMed grant indexing) had this linkage. */
      sourceReciterdb: boolean;
      /** True when reciterdb-only AND reciterdbFirstSeen is older than 12
       *  months — the UI shows a "Lower confidence" badge in this case. */
      isLowerConfidence: boolean;
    }>;
  }>;
  /** Clinical trials the scholar is an investigator on. Sourced from
   *  reciterdb (institutional spine + ClinicalTrials.gov enrichment) by
   *  etl/clinical-trials. EMPTY unless CLINICAL_TRIALS_SECTION is on — the
   *  section ships dark, so an unflagged env never surfaces trials even after
   *  the ETL backfill. Withdrawn trials are dropped here, not stored away. */
  clinicalTrials: Array<{
    protocolNumber: string;
    nctNumber: string | null;
    title: string;
    /** Raw institutional status (e.g. "Recruiting", "Completed"). */
    status: string | null;
    /** Coarse split for the Active/Completed grouping, derived from status. */
    isActive: boolean;
    /** YYYY-MM-DD, or null when the institutional status date didn't parse. */
    statusDate: string | null;
    /** Enriched study phase (e.g. "Phase 2/Phase 3"); null for non-NCT/N-A. */
    phase: string | null;
    studyType: string | null;
    principalSponsor: string | null;
    /** Derived role: 'Principal Investigator' | 'Investigator'. */
    role: string;
    conditions: string | null;
    briefSummary: string | null;
    enrollment: number | null;
    /** Where the detail came from ("ClinicalTrials.gov" today); null when only
     *  institutional data exists. Drives the data-vintage note + the
     *  third-party swap-point. */
    enrichmentSource: string | null;
  }>;
  /** Dataset deposits this scholar authored/deposited (S-Index / Bulk Data
   *  Rule spec, Phase 2). Sourced from reciterdb by etl/data-sharing. EMPTY
   *  unless DATA_SHARING_SECTION is on, or the scholar has opted in via
   *  `showDatasets` (the env default flipped off 2026-08-24) — ships dark,
   *  same precedent as clinicalTrials. All author positions (display scope, not metric scope —
   *  spec Attribution: display vs. metric). A per-contributor suppression
   *  (this scholar hid their own row) drops it from THIS profile only; a
   *  whole-entity suppression drops it everywhere. */
  datasets: Array<{
    datasetId: string;
    repository: string;
    accessionOrDoi: string;
    resourceType: string | null;
    dataType: string | null;
    /** 'open' | 'controlled'. */
    accessModel: string | null;
    depositYear: number | null;
    authorPosition: string;
    /** 'high' | 'low' | 'unclear' — null for databank rows. */
    confidence: string | null;
    /** DataCite titles[0].title, or CT.gov briefTitle for ClinicalTrials.gov
     *  rows (dataset title/metadata enrichment plan, #2350 Phase 2). Null
     *  until `scripts/bulk-data-rule/enrich_titles.py` backfills it. */
    title: string | null;
    /** DataCite descriptions[0].description; DOI-based repos only. */
    description: string | null;
    /** DataCite creators[].name — names only; DOI-based repos only. */
    creators: string[] | null;
    /** DataCite publisher; DOI-based repos only. */
    publisher: string | null;
    /** CT.gov phases[0]; ClinicalTrials.gov only. */
    trialPhase: string | null;
    /** CT.gov overallStatus; ClinicalTrials.gov only. */
    trialStatus: string | null;
    /** CT.gov conditions; ClinicalTrials.gov only. */
    trialConditions: string[] | null;
  }>;
  /** Licensable inventions from the WCM Center for Technology Licensing's public
   *  portfolio, attributed to this scholar by the CWID in the VIVO link CTL
   *  prints beside each PI. Ships dark behind AVAILABLE_TECHNOLOGIES_SECTION, so
   *  an unflagged env returns [] even after the ETL seed lands. */
  technologies: Array<{
    /** CTL's "Cornell Reference" docket number; null when the page omits it. */
    reference: string | null;
    title: string;
    /** Absolute URL of the public technology detail page on CTL's site. */
    url: string;
    /** CTL patent status ("US Application Filed"); null on ~61% of pages. */
    patentStatus: string | null;
    /** PMIDs of the papers CTL lists for the invention. Empty when none. */
    pmids: string[];
    /** CTL's "Technology Overview" as plain text (bullets joined one per line);
     *  null when the page has no overview section. Rendered behind a per-row
     *  "Overview" expander. */
    overview: string | null;
    /** True when the overview lists a "PoC Data" bullet; drives the POC DATA chip. */
    hasPocData: boolean;
  }>;
  /** News mentions of this scholar, scraped from the WCM Research news feed and
   *  attached by the VIVO cwid link (or a queue-confirmed prose name match).
   *  Ships dark behind NEWS_MENTIONS_SECTION, so an unflagged env returns []
   *  even after the ETL lands. Only published + per-row-visible rows appear. */
  news: Array<{
    /** Absolute URL of the public news article. */
    url: string;
    title: string;
    /** Publication date as ISO YYYY-MM-DD; null when the article carried none. */
    publishedAt: string | null;
    /** Listing excerpt; null when the source omitted it. */
    excerpt: string | null;
    /** Absolute thumbnail URL under the WCM origin; null when none. */
    thumbnailUrl: string | null;
  }>;
  /** Media highlights — press clips from the External Affairs "WCM in the News"
   *  digest (etl/news/clips.ts): news_mention rows with `outlet` set, published
   *  only after comms review. Same row shape as `news` plus the outlet. Dark
   *  unless MEDIA_HIGHLIGHTS_SECTION is on; `news` never carries these rows. */
  mediaHighlights: Array<
    ProfilePayload["news"][number] & {
      outlet: string;
      /** The story's other visible copies ("Also in …"), capped (`alsoIn`). */
      alsoIn: { shown: AlsoInLink[]; more: number };
    }
  >;
  keywords: ProfileKeywords;
  /** #799 — family-primary Methods lens rows. Empty when the lens flag is off
   *  or the `scholar_family` rollup has no rows for this scholar (dormant until
   *  the SCHOLAR_TOOL_SOURCE=s3 cutover). */
  families: ScholarFamilyView[];
  disclosures: Array<{
    entity: string | null;
    activityType: string | null;
    value: string | null;
    activityRelatesTo: string | null;
    activityGroup: string | null;
    description: string | null;
  }>;
  highlights: ProfilePublication[]; // top-3 first/senior, ranked by selected_highlights curve
  publications: ProfilePublication[]; // every confirmed authorship, year desc → dateAddedToEntrez desc
  /** Issue #5 — postdoctoral mentor, populated only for scholars whose
   *  roleCategory is 'postdoc' AND whose mentor resolves to an active
   *  scholar. Drives the sidebar "Postdoctoral Mentor" card. */
  postdoctoralMentor: {
    cwid: string;
    slug: string;
    publishedName: string;
    primaryTitle: string | null;
    identityImageEndpoint: string;
    /** #536 — the sidebar card renders the mentor name as plain text rather
     *  than a profile link when the mentor is a hidden identity class. */
    roleCategory: string | null;
  } | null;
  /** Issue #90 — preferred NIH RePORTER PI profile_id, when the scholar
   *  has appeared on at least one NIH grant we could resolve. Drives the
   *  outbound "View NIH portfolio on RePORTER ↗" link in the Funding
   *  section header. Null when no mapping exists. */
  nihReporterProfileId: number | null;
  /** #1103 — the scholar's ACTIVE center memberships (reverse of the center
   *  roster), for the sidebar "Centers" card. Empty when PROFILE_CENTER_AFFILIATION
   *  is off (the reverse query is never issued) or the scholar has no active
   *  membership. Prisma-sourced; carries no search-index/browse-facet key. */
  centers: ScholarCenterAffiliation[];
  /** section-visibility-spec — the per-scholar section keys currently HIDDEN
   *  (`field_override(scholar, <key>)` = "true"), a subset of
   *  `SECTION_VISIBILITY_FIELDS`. The data for the six payload-carried sections
   *  (education / funding / centers / postdoc mentor / clinical trials / methods)
   *  is already emptied above when hidden, so nothing leaks; this array is
   *  surfaced for the two the render body still gates itself — `hideMentoring`
   *  (skip the separate live mentee fetch) and `hideMethods` (also suppress the
   *  audience-gated sensitive-family reveal). `hideEducationYears` may also
   *  appear; it strips the year off each education entry rather than hiding a
   *  section, and needs no render gate. Empty for a fully-public profile. */
  hiddenSections: string[];
};

/**
 * Apply spec line 43 appointment filtering:
 *   - Primary first (drives ordering — but DB also orders by isPrimary desc)
 *   - Active only by default for the public list (callers can show past via expander)
 *   - Interim excluded if any non-interim exists
 *
 * This function returns ALL appointments with `isActive` annotated; the UI
 * decides how to present them.
 */
/** A published news_mention row as the profile renders it (News and Media highlights). */
/** A Media highlights clip as the profile shows it: headline, outlet, date — NO
 *  excerpt. A clip's text is the digest's "• Dr. X" bullet: usually just the
 *  scholar's own name, occasionally a one-line summary of unknown authorship
 *  (the digest is a Muck Rack newsletter). It still drives matching and shows to
 *  reviewers in /edit/media-highlights-queue; it is never published. */
export function toClipRow(
  n: Parameters<typeof toNewsRow>[0] & { outlet: string },
): Omit<ProfilePayload["mediaHighlights"][number], "alsoIn"> {
  return { ...toNewsRow(n), excerpt: null, outlet: n.outlet };
}

/**
 * One profile entry per clip STORY (story grouping, lib/edit/clip-repeats.ts):
 * each lead — a visible clip with no `duplicateOf` — carrying its visible
 * copies as "Also in …" links, first seen first. `rows` are the scholar's
 * published, profile-visible clips. A copy whose lead is not among them is
 * dropped: hiding the lead hides the whole story.
 */
export function toClipStories(
  rows: ReadonlyArray<Parameters<typeof toNewsRow>[0] & { id: string; outlet: string; duplicateOf: string | null }>,
): ProfilePayload["mediaHighlights"] {
  const copiesOf = new Map<string, typeof rows[number][]>();
  for (const r of rows) {
    if (r.duplicateOf) copiesOf.set(r.duplicateOf, [...(copiesOf.get(r.duplicateOf) ?? []), r]);
  }
  const time = (d: Date | null) => (d ? d.getTime() : Number.MAX_SAFE_INTEGER);
  return rows
    .filter((r) => r.duplicateOf === null)
    .map((lead) => {
      const copies = [...(copiesOf.get(lead.id) ?? [])].sort((a, b) => time(a.publishedAt) - time(b.publishedAt));
      return { ...toClipRow(lead), alsoIn: alsoIn(lead.outlet, copies) };
    });
}

function toNewsRow(n: {
  url: string;
  title: string;
  publishedAt: Date | null;
  excerpt: string | null;
  thumbnailUrl: string | null;
}): ProfilePayload["news"][number] {
  return {
    url: n.url,
    title: n.title,
    publishedAt: n.publishedAt ? n.publishedAt.toISOString().slice(0, 10) : null,
    excerpt: n.excerpt,
    thumbnailUrl: n.thumbnailUrl,
  };
}

function annotateAppointments<
  T extends { startDate: Date | null; endDate: Date | null; isInterim: boolean },
>(appts: T[], now: Date) {
  const annotated = appts.map((a) => ({
    ...a,
    isActive: a.endDate === null || a.endDate.getTime() > now.getTime(),
  }));
  // Spec line 46: interim excluded if any non-interim exists.
  const hasNonInterimActive = annotated.some((a) => a.isActive && !a.isInterim);
  if (hasNonInterimActive) {
    return annotated.filter((a) => !(a.isActive && a.isInterim));
  }
  return annotated;
}

/**
 * Collapse multiple SOR-flagged primary appointments down to a single visible
 * "Primary" designation. The WOOFA SOR can mark a scholar as primary in more
 * than one department (joint chairs, dual-affiliation chairs); rendering two
 * "Primary" badges is confusing for the reader.
 *
 * Tie-break order, applied only across rows where DB `isPrimary === true`:
 *   1. Title starts with "Chair" / "Chairman" / "Chairperson" / "Chairwoman".
 *   2. Title starts with "Director".
 *   3. Earliest startDate (longest-tenured).
 *
 * Rows that lose the tie-break get `isPrimary: false`. DB rows are NOT
 * modified — the underlying SOR truth is preserved on the Appointment table.
 */
function collapseToSingleVisiblePrimary<
  T extends { title: string; isPrimary: boolean; startDate: Date | null },
>(appts: T[]): T[] {
  const primaries = appts.filter((a) => a.isPrimary);
  if (primaries.length <= 1) return appts;
  const isChair = (t: string) => /^Chair(man|person|woman)?\b/i.test(t);
  const isDirector = (t: string) => /^Director\b/i.test(t);
  const ranked = primaries
    .map((a, idx) => ({ a, idx }))
    .sort((x, y) => {
      const xc = isChair(x.a.title);
      const yc = isChair(y.a.title);
      if (xc !== yc) return xc ? -1 : 1;
      const xd = isDirector(x.a.title);
      const yd = isDirector(y.a.title);
      if (xd !== yd) return xd ? -1 : 1;
      const xs = x.a.startDate?.getTime() ?? Infinity;
      const ys = y.a.startDate?.getTime() ?? Infinity;
      return xs - ys;
    });
  const winner = ranked[0].a;
  return appts.map((a) => (a.isPrimary && a !== winner ? { ...a, isPrimary: false } : a));
}

/**
 * Issue #169 — guarantee the profile owner appears in `AuthorChipRow`'s
 * visible window. The component slices the list to the first
 * CHIP_CAP_VISIBLE entries; when upstream author-position data is sparse
 * (e.g. PMID 34741892, where 8 of 9 confirmed WCM authors carry
 * position=0), Prisma's `orderBy: { position: "asc" }` lands a real
 * position-N author at the end of the list and CHIP_CAP_VISIBLE drops
 * them.
 *
 * If the owner is already in the visible window we leave the order
 * untouched. Otherwise we move them into the last visible slot,
 * preserving their first/last role styling.
 *
 * #2227 — this guard is PERMANENT, not a stopgap. `position = 0` is a
 * sentinel for "middle author, rank unknown" (3,917 confirmed WCM
 * authorships), emitted when ReCiter's `analysis_summary_author_list` has no
 * row for that (pmid, cwid) and only the categorical first/last/penultimate
 * signal survives. There is no upstream rank to backfill, so the sort will
 * keep floating those rows to the front — see the `position` comment in
 * prisma/schema.prisma.
 */
const CHIP_CAP_VISIBLE = 5;
function ensureOwnerInChipWindow<T extends { cwid: string }>(authors: T[], ownerCwid: string): T[] {
  const idx = authors.findIndex((a) => a.cwid === ownerCwid);
  if (idx < 0 || idx < CHIP_CAP_VISIBLE) return authors;
  const owner = authors[idx];
  const next = authors.slice();
  next.splice(idx, 1);
  next.splice(CHIP_CAP_VISIBLE - 1, 0, owner);
  return next;
}

/** Moved to lib/clinical-trial-status.ts (import-free, so the area-signal
 *  eligibility can share it); re-exported for the existing importers. */
export { isHiddenTrialStatus };

/** Coarse Active vs Completed split for the trial section, from the raw status.
 *  The live source is the institutional `overallCurrentStatus` — "OPEN TO
 *  ACCRUAL" is the only actively-enrolling state ("CLOSED TO ACCRUAL", "IRB STUDY
 *  CLOSURE", "SUSPENDED" fall through to completed). The ClinicalTrials.gov terms
 *  are also matched so an enriched/future CTgov status classifies correctly.
 *  @internal exported for tests. */
export function isActiveTrialStatus(status: string | null): boolean {
  const s = (status ?? "").toLowerCase();
  if (!s) return false;
  return (
    s.includes("open to accrual") || // institutional: actively enrolling
    s.includes("recruiting") || // ClinicalTrials.gov (covers "not yet recruiting")
    s.includes("enrolling") ||
    s.includes("active") || // CTgov "active, not recruiting"
    s.includes("available")
  );
}

export const getScholarFullProfileBySlug = cache(
  async (
    slug: string,
    now: Date = new Date(),
    /** #1997 — opt OUT of the `hideEducationYears` strip. The hide is a PUBLIC-
     *  profile control, so the private, write-authorized CV export keeps the
     *  graduation years. Defaults to the stripped payload: a caller that forgets
     *  this cannot leak a year, only a caller that asks for one gets it. */
    opts?: { includeHiddenEducationYears?: boolean },
  ): Promise<ProfilePayload | null> => {
    const scholar = await prisma.scholar.findFirst({
      where: { slug, deletedAt: null, status: "active" },
      include: {
        appointments: {
          orderBy: [{ isPrimary: "desc" }, { startDate: "desc" }],
        },
        // #1568 — self-asserted appointments (profile-only). Ordered to match the
        // editor + GET route (manual sortOrder, then entry time). Hidden rows are
        // dropped at LOAD (like `hideEducation`) so they never enter the public
        // payload — the editor reads hidden rows separately via GET /api/edit/appointment.
        profileAppointments: {
          where: { showOnProfile: true },
          orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
        },
        // #1760 — honors & distinctions (profile-only). THE GATE: a row is read
        // only when it is BOTH `published` and shown. The Phase 3 roster sweep
        // writes `pending` rows for the Dean's office to confirm and NEVER
        // auto-publishes, so a `pending`/`rejected` row must not enter this
        // payload — gating here means an unconfirmed honor cannot reach the
        // client even if a render-side guard is later dropped.
        //
        // `year: desc` is the payload's stable order, but it is NOT the display
        // contract: the view re-sorts explicitly (category in enum order, then
        // year desc / nulls last) rather than trusting MySQL's null placement,
        // which no local test here can observe. `name` breaks ties so the cached
        // payload is deterministic.
        honors: {
          where: { status: "published", showOnProfile: true },
          orderBy: [{ year: "desc" }, { name: "asc" }],
        },
        educations: {
          orderBy: [{ year: "desc" }],
        },
        trainings: {
          orderBy: [{ yearFrom: "desc" }, { yearTo: "desc" }],
        },
        grants: {
          orderBy: [{ endDate: "desc" }, { startDate: "desc" }],
          include: {
            publications: {
              include: {
                publication: {
                  select: {
                    pmid: true,
                    title: true,
                    journal: true,
                    year: true,
                    citationCount: true,
                  },
                },
              },
            },
          },
        },
        coiActivities: {
          orderBy: [{ activityGroup: "asc" }, { entity: "asc" }],
        },
        // Clinical trials (#clinical-trials). Always joined (a small, usually-empty
        // relation); the payload is gated dark in the mapper below, so an env with
        // CLINICAL_TRIALS_SECTION off returns [] even after the ETL backfill lands.
        clinicalTrials: {
          include: { trial: true },
        },
        // Dataset deposits (#data-sharing, Phase 2). Always joined (a small,
        // usually-empty relation until the ETL bridge produces real rows);
        // the payload is gated dark in the mapper below, same DATA_SHARING_SECTION
        // precedent as clinicalTrials/CLINICAL_TRIALS_SECTION.
        datasetDeposits: {
          include: { dataset: true },
        },
        // CTL available technologies. Always joined (a small, usually-empty
        // relation); the payload is gated dark in the mapper below, so an env
        // with AVAILABLE_TECHNOLOGIES_SECTION off returns [] even after the ETL
        // seed lands.
        technologies: {
          orderBy: [{ title: "asc" }],
        },
        // News mentions. Filtered to published + per-row-visible AT THE QUERY (a
        // scholar can accrue many pending/rejected rows that must never reach the
        // payload); additionally gated dark in the mapper below, so an env with
        // NEWS_MENTIONS_SECTION off returns [] even after the ETL lands.
        newsMentions: {
          where: { status: "published", showOnProfile: true },
          orderBy: [{ publishedAt: "desc" }],
        },
        // Issue #167 — surface the division name so the sidebar can render
        // "<Division> (<Department>)". Department display still comes from
        // the existing `primaryDepartment` text column.
        division: { select: { name: true } },
        // #684 — the department page slug, so the sidebar department name can
        // link to /departments/<slug> (null when the scholar's deptCode has no
        // joined Department row). `officialName` is the curated ceremonial name
        // (e.g. ED "Library" -> "Samuel J. Wood Library") preferred over the raw
        // `primaryDepartment` string for display; falls back when NULL.
        department: { select: { slug: true, officialName: true } },
        // Issue #5 — surface the postdoctoral mentor on the sidebar. Hide
        // soft-deleted / suppressed mentors at the API layer so the card
        // never points at a hidden profile.
        postdoctoralMentor: {
          select: {
            cwid: true,
            slug: true,
            preferredName: true,
            postnominal: true,
            primaryTitle: true,
            deletedAt: true,
            status: true,
            roleCategory: true,
            hasHeadshot: true,
          },
        },
      },
    });
    if (!scholar) return null;

    // These reads are all keyed only on the (already-fetched) scholar cwid and
    // have no data dependency on one another, so they run concurrently in one
    // round of awaits rather than serially. Anything that consumes `authorships`
    // (suppressions, ranking) stays sequential below, after this resolves.
    //   - effectiveOverview      — field_override('overview') merge (#356)
    //   - authorships            — drives the publications list (#63 type filter)
    //   - nihProfileRow          — preferred NIH RePORTER profile_id (#90)
    //   - families               — gated Methods-lens rows (#799); [] when off
    //   - manualHighlightPmids   — field_override('selectedHighlightPmids') (#836);
    //                              read only when the flag is on, else null (dark)
    //   - projectSiblingRows     — sibling PD/PI rows on this scholar's funding
    //                              projects, for the grants[].isMultiPi flag
    const [
      effectiveOverview,
      authorships,
      nihProfileRow,
      families,
      manualHighlightPmids,
      centers,
      leadershipTitles,
      sectionOverrideRows,
      projectSiblingRows,
      profileLinks,
    ] = await Promise.all([
      // The effective `overview` merges a manual `field_override` over the ETL
      // column at read time (#356, lib/api/manual-layer.ts). A self-edited bio is
      // sanitized on write, so it is rendered as-is.
      getEffectiveOverview(scholar.cwid, scholar.overview, prisma),
      // Authorships for this scholar — drives the publications list. Pull author
      // rows for every publication so coauthor chips can be rendered. Issue #63:
      // drop Retraction / Erratum rows at fetch time so the list, header counts,
      // and keyword aggregation all see the same filtered set.
      prisma.publicationAuthor.findMany({
        where: {
          cwid: scholar.cwid,
          isConfirmed: true,
          publication: { publicationType: { notIn: [...NEVER_DISPLAY_TYPES] } },
        },
        include: {
          publication: {
            // Tight projection — the publications table carries the huge
            // `fullAuthorsString` (db.Text) plus ~12 scalars this read never
            // touches. Select only the scalars the mappers below consume
            // (verified against every `a.publication.<field>` access) so the row
            // stays small. `authors` + `publicationScores` are unchanged (nested
            // relations are listed alongside scalars under `select`).
            select: {
              pmid: true,
              title: true,
              authorsString: true,
              journal: true,
              year: true,
              publicationType: true,
              citationCount: true,
              authorityBodies: true,
              guidelineCount: true,
              reviewCount: true,
              trialCount: true,
              dateAddedToEntrez: true,
              doi: true,
              pmcid: true,
              pubmedUrl: true,
              ecommonsLink: true,
              meshTerms: true,
              impactScore: true,
              authors: {
                // WCM authorship rows only — a projection guard, not a
                // behavior change: the `wcmAuthors` mapper below already
                // requires `au.scholar`, which a null-cwid row never has, so
                // output is identical with or without it. No deployed
                // environment holds a null-cwid row anyway: the only writer
                // that runs deployed, `buildAuthorshipRows` in
                // etl/reciter/index.ts, skips authors outside `ourCwidSet`
                // and returns an `AuthorshipRow` whose `cwid` is a
                // non-nullable `string`, and the FK that could mint one with
                // no writer involved (`PublicationAuthor.scholar` is
                // `onDelete: SetNull`) never fires, because no deployed path
                // hard-deletes a `Scholar` — only `seed/index.ts` does, and
                // departures soft-delete via `deletedAt`. Staging was counted
                // as a check on that (0 of 285,587, 2026-09); other
                // environments were not counted. `seed/publications.ts` is
                // the one writer of non-WCM rows. This keeps such rows from
                // being hauled over the wire per publication just to be
                // dropped.
                //
                // Confirmed rows only (#2261, parity with #2220 on the home
                // spotlight and every other chip surface in lib/api): the
                // owner query above filters `isConfirmed: true`, and
                // resolveDarkPmids gates darkness over confirmed authors, so
                // the chip row must count the same authors.
                where: { isConfirmed: true, cwid: { not: null } },
                orderBy: { position: "asc" },
                include: {
                  scholar: {
                    select: {
                      cwid: true,
                      slug: true,
                      preferredName: true,
                      deletedAt: true,
                      status: true,
                      roleCategory: true,
                      hasHeadshot: true,
                    },
                  },
                },
              },
              // ReCiterAI per-scholar publication score (D-08). Filtered to this
              // scholar's row only; PublicationScore is keyed by (cwid, pmid)
              // unique pair so this returns at most one row per publication.
              publicationScores: { where: { cwid: scholar.cwid } },
            },
          },
        },
      }),
      // Issue #90 — preferred NIH RePORTER profile_id for this scholar, used to
      // render the outbound "View NIH portfolio on RePORTER" link in the Funding
      // section header. Null when no mapping was found by the etl:nih-profile
      // resolver.
      prisma.personNihProfile.findFirst({
        where: { cwid: scholar.cwid, isPreferred: true },
        select: { nihProfileId: true },
      }),
      // #799 — family-primary Methods lens rows (gated + overlay-filtered).
      // Returns [] when the lens flag is off, so this is a no-op until on.
      loadScholarFamilies(scholar.cwid),
      // #836 — the scholar's manual Highlights override, in stored order, read
      // only when the flag is on (else null, keeping the feature fully dark).
      // The precedence/visibility resolution happens below once the ranked AI
      // set exists; this fetch is independent and only the read is hoisted here.
      isManualHighlightsEnabled()
        ? getSelectedHighlightPmids(scholar.cwid, prisma)
        : Promise.resolve(null),
      // #1103 — the scholar's ACTIVE center memberships for the "Centers" card,
      // read only when the flag is on (else [] — the reverse query is never
      // issued, keeping the feature fully dark). Date-filtered inside the loader.
      isProfileCenterAffiliationEnabled()
        ? getScholarCenterAffiliations(scholar.cwid)
        : Promise.resolve([] as ScholarCenterAffiliation[]),
      // #1266 — leadership-role title lines (Chair / Chief / Center Director /
      // Program Leader), rendered beneath the academic rank. Each query below
      // returns 0-1 rows for almost every scholar. Department/division
      // leadership is ETL-synced nightly (`etl/ed/index.ts`'s
      // `writeUnitLeaderAssignment`); center director and program-leader
      // assignments are curated and sparse, so those lines appear only where
      // curation exists — an empty array renders nothing.
      Promise.all([
        // #2542 contract A — department leadership is an `OrgUnitRoleAssignment`
        // row only; `Department.chairCwid` no longer exists as a read source.
        // `profileTitle` gates whether holding the role is a title at all.
        prisma.orgUnitRoleAssignment.findMany({
          where: {
            cwid: scholar.cwid,
            entityType: "department",
            role: { roleGroup: "leadership", profileTitle: true },
          },
          select: {
            entityId: true,
            interim: true,
            sortOrder: true,
            role: { select: { label: true } },
          },
          orderBy: [{ sortOrder: "asc" }, { entityId: "asc" }],
        }),
        // Same shape for divisions — `Division.chiefCwid` no longer exists as
        // a read source.
        prisma.orgUnitRoleAssignment.findMany({
          where: {
            cwid: scholar.cwid,
            entityType: "division",
            role: { roleGroup: "leadership", profileTitle: true },
          },
          select: {
            entityId: true,
            interim: true,
            sortOrder: true,
            role: { select: { label: true } },
          },
          orderBy: [{ sortOrder: "asc" }, { entityId: "asc" }],
        }),
        // #2542 — center leadership is an `OrgUnitRoleAssignment` row, not
        // `Center.directorCwid`. `profileTitle` is what decides whether holding
        // a role shows as a title here: the `center_program` `coe_liaison`
        // entry below deliberately seeds `profileTitle: false`, so it never
        // surfaces. The center's NAME is resolved separately — the assignment
        // is polymorphic on (entityType, entityId) with no FK to `center`.
        prisma.orgUnitRoleAssignment.findMany({
          where: {
            cwid: scholar.cwid,
            entityType: CENTER_ENTITY_TYPE,
            role: { roleGroup: "leadership", profileTitle: true },
          },
          select: {
            entityId: true,
            interim: true,
            sortOrder: true,
            role: { select: { label: true } },
          },
          orderBy: [{ sortOrder: "asc" }, { entityId: "asc" }],
        }),
        // #2558 — program leadership is an `OrgUnitRoleAssignment` row too,
        // `entityType: "center_program"`, `entityId`
        // `"{centerCode}:{programCode}"`. `profileTitle` gates it exactly as
        // it does above: `coe_liaison` seeds `profileTitle: false`, so this
        // query only ever surfaces `leader` rows. The assignment carries no FK
        // to `CenterProgram`, so the program's label and center name are
        // resolved separately, below. Contract PR — the retired per-program
        // leader table's dual-read fallback is gone; this is the only source
        // now.
        prisma.orgUnitRoleAssignment.findMany({
          where: {
            cwid: scholar.cwid,
            entityType: CENTER_PROGRAM_ENTITY_TYPE,
            role: { roleGroup: "leadership", profileTitle: true },
          },
          select: {
            entityId: true,
            interim: true,
            sortOrder: true,
            role: { select: { label: true } },
          },
          orderBy: [{ sortOrder: "asc" }, { entityId: "asc" }],
        }),
      ]).then(async ([deptAssignments, divAssignments, dirCenters, progAssignments]) => {
        // One batched name lookup for the centers the assignments point at.
        const dirCenterRows = dirCenters.length
          ? await prisma.center.findMany({
              where: { code: { in: dirCenters.map((c) => c.entityId) } },
              select: { code: true, name: true, officialName: true },
            })
          : [];
        const dirCenterName = new Map(
          dirCenterRows.map((c) => [c.code, c.officialName ?? c.name]),
        );
        // Same batched-name-lookup shape for the departments/divisions the
        // assignments point at — the assignment carries no FK to either
        // table, only the unit's code.
        const [deptAssignmentRows, divAssignmentRows] = await Promise.all([
          deptAssignments.length
            ? prisma.department.findMany({
                where: { code: { in: deptAssignments.map((a) => a.entityId) } },
                select: { code: true, name: true, officialName: true },
              })
            : Promise.resolve([]),
          divAssignments.length
            ? prisma.division.findMany({
                where: { code: { in: divAssignments.map((a) => a.entityId) } },
                select: { code: true, name: true },
              })
            : Promise.resolve([]),
        ]);
        const deptAssignmentName = new Map(
          deptAssignmentRows.map((d) => [d.code, d.officialName ?? d.name]),
        );
        const divAssignmentName = new Map(divAssignmentRows.map((d) => [d.code, d.name]));
        // #2558 Phase 1 — batched (label, center name) lookup for the programs
        // `progAssignments` points at. The assignment carries no FK to
        // `CenterProgram`, only its polymorphic `entityId`
        // (`"{centerCode}:{programCode}"`), so it is parsed back apart here.
        const progAssignmentInfo = new Map<string, { label: string; centerName: string }>();
        if (progAssignments.length > 0) {
          const pairs = progAssignments.map((a) => {
            const [centerCode, programCode] = a.entityId.split(":");
            return { centerCode: centerCode ?? "", programCode: programCode ?? "" };
          });
          const programRows = await prisma.centerProgram.findMany({
            where: { OR: pairs.map((p) => ({ centerCode: p.centerCode, code: p.programCode })) },
            select: {
              centerCode: true,
              code: true,
              label: true,
              center: { select: { name: true, officialName: true } },
            },
          });
          for (const p of programRows) {
            progAssignmentInfo.set(`${p.centerCode}:${p.code}`, {
              label: p.label,
              centerName: p.center.officialName ?? p.center.name,
            });
          }
        }
        // Vice Chair roles (`UnitLeadershipRole`) — department-authored titles,
        // shown verbatim after the chair line. Dark unless the flag is on.
        const viceChairTitles = isUnitLeadershipEnabled()
          ? await loadProfileViceChairTitles(scholar.cwid, prisma)
          : [];
        return [
          // Departments — sole source is the assignment table (#2542 contract A).
          ...deptAssignments.flatMap((a) => {
            const unitName = deptAssignmentName.get(a.entityId);
            return unitName
              ? [`${formatLeadershipTitle(a.role.label, a.interim)}, ${unitName}`]
              : [];
          }),
          ...viceChairTitles,
          // Divisions — sole source is the assignment table.
          ...divAssignments.flatMap((a) => {
            const unitName = divAssignmentName.get(a.entityId);
            return unitName
              ? [`${formatLeadershipTitle(a.role.label, a.interim)}, ${unitName}`]
              : [];
          }),
          // A row whose center vanished contributes no title line rather than a
          // half-rendered one.
          ...dirCenters.flatMap((c) => {
            const unitName = dirCenterName.get(c.entityId);
            return unitName
              ? [`${formatLeadershipTitle(c.role.label, c.interim)}, ${unitName}`]
              : [];
          }),
          // #2558 — programs covered by an assignment row. The label comes from
          // the vocabulary (seeded "Leader"), matching every other assignment
          // branch above.
          ...progAssignments.flatMap((a) => {
            const info = progAssignmentInfo.get(a.entityId);
            return info
              ? [`${formatLeadershipTitle(a.role.label, a.interim)}, ${info.label} (${info.centerName})`]
              : [];
          }),
        ];
      }),
      // section-visibility-spec — the per-scholar section-hide overrides. Only
      // rows set to "true" (hidden) are read; a "false" row (or none) is "shown".
      // Filters the payload below so a hidden section's data never ships.
      prisma.fieldOverride.findMany({
        where: {
          entityType: "scholar",
          entityId: scholar.cwid,
          fieldName: { in: [...SECTION_VISIBILITY_FIELDS] },
          value: "true",
        },
        select: { fieldName: true },
      }),
      // The sibling PD/PI rows on this scholar's funding projects — the ONE extra
      // query behind `grants[].isMultiPi`. The nested `grants` relation above
      // holds only this scholar's rows, so it can never see a co-PD/PI; without
      // this the contact PI of a multiple-PI award reads a plain "PI". Rides in
      // this round (it needs nothing but the already-fetched grant rows) so it
      // costs no extra round trip. Skipped entirely for a scholar with no grants.
      loadProjectSiblingRows(scholar.grants),
      // #2699 — external profile links, read only when the flag is on (else `{}`,
      // keeping the surface fully dark).
      isProfileLinksEnabled() ? getProfileLinks(scholar.cwid, prisma) : Promise.resolve({}),
    ]);
    const hiddenSections = new Set(sectionOverrideRows.map((r) => r.fieldName));

    // #356 — publication suppression. A publication this scholar has hidden
    // (a per-author suppression on their own cwid), or one taken down whole,
    // drops from their record entirely: the publications list, Selected
    // highlights, and the keyword cloud all derive from `visibleAuthorships`.
    // The grant-linked publications in the Funding section are filtered the same
    // way below, so every profile pmid is covered by this one suppression load.
    const grantPmids = scholar.grants.flatMap((g) =>
      g.publications.map((gp) => gp.publication.pmid),
    );
    const suppressions = await loadPublicationSuppressions(
      [...authorships.map((a) => a.publication.pmid), ...grantPmids],
      prisma,
    );
    const visibleAuthorships = authorships.filter(
      (a) =>
        !isAuthorHidden(suppressions, a.publication.pmid, scholar.cwid) &&
        !suppressions.darkPmids.has(a.publication.pmid),
    );

    // #160 — whole-entity suppressions. A hidden education / appointment / grant
    // drops from the profile (sidebars + funding section). Keyed on the stable
    // `externalId` (#352). A grant row is per-investigator, so suppressing it
    // hides that one role from this profile.
    const [suppressedEducationIds, suppressedAppointmentIds, suppressedGrantIds] =
      await Promise.all([
        // Training rows hide under the `education` type, so one load covers both.
        loadEntitySuppressions(
          "education",
          [
            ...scholar.educations.map((e) => e.externalId),
            ...scholar.trainings.map((t) => t.externalId),
          ],
          prisma,
        ),
        loadEntitySuppressions(
          "appointment",
          scholar.appointments.map((a) => a.externalId),
          prisma,
        ),
        // The sibling rows are folded into the SAME id-scoped load (it de-dupes
        // its `in` list), so respecting #160 on a co-PD/PI's row costs no extra
        // query. `loadAllGrantSuppressions` is batch-only by contract (ADR-005 —
        // no whole-table read on a request), which is why this stays id-scoped.
        loadEntitySuppressions(
          "grant",
          [
            ...scholar.grants.map((g) => g.externalId),
            ...projectSiblingRows.map((r) => r.externalId),
          ].filter((id): id is string => id !== null),
          prisma,
        ),
      ]);
    // Dataset deposits (#data-sharing) — per-contributor suppression, same
    // shape as publication (a wrong extraction on one co-author's profile
    // shouldn't take the row down for every depositor). Flag-gated like the
    // mapper below (dark unless DATA_SHARING_SECTION is on, OR the scholar's
    // own `showDatasets` opt-in — the env default flipped off 2026-08-24) so
    // this never touches `scholar.datasetDeposits` in an env/test fixture that
    // predates the relation.
    const datasetsSectionOn =
      (process.env.DATA_SHARING_SECTION === "on" && !hiddenSections.has("hideDatasets")) ||
      hiddenSections.has("showDatasets");
    const datasetSuppressions = datasetsSectionOn
      ? await loadContributorSuppressions(
          "dataset_deposit",
          scholar.datasetDeposits.map((pd) => pd.datasetId),
          prisma,
        )
      : { darkIds: new Set<string>(), hiddenContributorsById: new Map<string, ReadonlySet<string>>() };
    // Project keys with ≥2 distinct PI-standing cwids, resolved back to the
    // grant `externalId`s that belong to them (#2063 vocabulary, same rule as
    // `projectFromRows`). A Set lookup in the mapper below — no per-row work.
    const multiPiGrantIds = multiPiExternalIds(projectSiblingRows, suppressedGrantIds);

    // #2118c — the only consumer of `Publication.abstract` on this list is the
    // `hasAbstract` boolean below; Prisma has no "select this @db.Text column
    // but only as a boolean" projection, so selecting `abstract: true` in the
    // query above transferred every full abstract (hundreds of KB) just to
    // compute Boolean(...). `abstract` is used here only as a WHERE predicate
    // (MySQL evaluates it server-side) — `pmid` is the only column selected,
    // so the text itself is never sent back.
    const pmidsWithAbstract =
      visibleAuthorships.length === 0
        ? new Set<string>()
        : new Set(
            (
              await prisma.publication.findMany({
                where: {
                  pmid: { in: visibleAuthorships.map((a) => a.publication.pmid) },
                  NOT: [{ abstract: null }, { abstract: "" }],
                },
                select: { pmid: true },
              })
            ).map((r) => r.pmid),
          );

    // #2223 — the co-author chip kill switch. Resolved once per profile render
    // and applied to `wcmAuthors` below; see the filter there for why the
    // pre-existing deletedAt/status test was not the gate its name suggested.
    const includeHiddenStudentChips = resolveHiddenStudentCoauthorChips();

    const rankablePubs = visibleAuthorships.map((a) => {
      // ReCiterAI publication score for this scholar+pmid pair (D-08). Source
      // chain after issue #316 PR-A: prefer the per-scholar PublicationScore
      // (currently empty in prototype — populated by a future per-(cwid, pmid)
      // projection), then fall back to the per-pmid global `Publication.impactScore`
      // landed by the IMPACT# DynamoDB ETL block. Pre-2020 papers and papers
      // ReCiterAI didn't score yield 0, which legitimately excludes them from
      // Selected highlights per D-15.
      //
      // The previous fallback ran a MAX-collapse over `publication_topic.impact_score`
      // because the global score had no home column; that workaround was retired in
      // PR-B of #316 once `Publication.impactScore` came online.
      const pubImpact =
        a.publication.impactScore !== null && a.publication.impactScore !== undefined
          ? Number(a.publication.impactScore)
          : 0;
      // Trials ride the same line as the modal's trials section, so the same flag gates them.
      const policy = policyCitationBadgesOn()
        ? toPolicyRollup({ ...a.publication, trialCount: trialCitationsModalOn() ? a.publication.trialCount : 0 })
        : null;
      return {
        pmid: a.publication.pmid,
        title: a.publication.title,
        authorsString: a.publication.authorsString,
        journal: a.publication.journal,
        year: a.publication.year,
        publicationType: a.publication.publicationType,
        citationCount: a.publication.citationCount, // display-only — NOT used by Variant B ranking
        reciteraiImpact: a.publication.publicationScores[0]?.score ?? pubImpact,
        dateAddedToEntrez: a.publication.dateAddedToEntrez,
        doi: a.publication.doi,
        pmcid: a.publication.pmcid,
        pubmedUrl: a.publication.pubmedUrl,
        ecommonsLink: a.publication.ecommonsLink,
        authorship: {
          isFirst: a.isFirst,
          isLast: a.isLast,
          isPenultimate: a.isPenultimate,
          isCo: (a.isFirst && a.position > 1) || (a.isLast && a.position < a.totalAuthors),
        },
        isConfirmed: a.isConfirmed,
        meshTerms: normalizeMeshTerms(a.publication.meshTerms),
        hasAbstract: pmidsWithAbstract.has(a.publication.pmid),
        ...(policy ? { policy } : {}),
        // All confirmed WCM authors on this publication, including the profile
        // owner. Same chip-row shape as topic/search; the page renders chips and
        // omits the plain authorsString to avoid duplicating WCM author names.
        wcmAuthors: ensureOwnerInChipWindow(
          a.publication.authors
            .filter(
              (au) =>
                au.scholar &&
                !au.scholar.deletedAt &&
                au.scholar.status === "active" &&
                // #2223 — COAUTHOR_HIDDEN_STUDENT_CHIPS now governs THIS surface,
                // which §5 of the QA runbook names but which never read the flag.
                // The three tests above are not a hidden-student gate on prod
                // data: 690 doctoral students carry the bare `doctoral_student`
                // with `deleted_at IS NULL` and `status='active'`, so they pass
                // unconditionally and flag-off removed nobody from this chip row.
                // Flag ON is byte-identical to before (they render NON-LINKED via
                // isPubliclyDisplayed in the chip component, per #1026); flag OFF
                // now means what the runbook says — absent entirely.
                (includeHiddenStudentChips || isPubliclyDisplayed(au.scholar.roleCategory)) &&
                // #356 — a co-author who hid this publication drops from its chips.
                !isAuthorHidden(suppressions, a.publication.pmid, au.scholar.cwid),
            )
            .map((au) => ({
              name: au.scholar!.preferredName,
              cwid: au.scholar!.cwid,
              slug: au.scholar!.slug,
              identityImageEndpoint: headshotUrl(au.scholar!.cwid, au.scholar!.hasHeadshot),
              isFirst: au.isFirst,
              isLast: au.isLast,
              position: au.position,
              roleCategory: au.scholar!.roleCategory,
            })),
          scholar.cwid,
        ),
      };
    });

    // AI-selected Highlights — the top-N first/senior pubs by the
    // `selected_highlights` curve. `rankablePubs` is already suppression-filtered
    // (it derives from `visibleAuthorships`), so neither these nor any manual
    // override below can resurface a hidden publication.
    const aiHighlights = rankForSelectedHighlights(rankablePubs, now).slice(
      0,
      MAX_SELECTED_HIGHLIGHTS,
    );
    // #836 — `manualHighlightPmids` (the scholar's stored override, or null when
    // the flag is off / no override) was fetched in the cwid-only Promise.all
    // above. When the flag is on it takes precedence over the AI selection, in
    // stored order, restricted to their still-visible publications
    // (`pickManualHighlights` drops any suppressed/out-of-set pmid and falls back
    // to the AI set if none survive). Flag off ⇒ the read was never issued, so the
    // feature is fully dark.
    let highlights: ProfilePublication[];
    if (manualHighlightPmids && manualHighlightPmids.length > 0) {
      // Only when a manual override is actually present do we build the pickable
      // pool — every visible pub (not just the AI-positive ones), carrying its
      // `selected_highlights` score so the picked `ProfilePublication` has the same
      // `score` shape the AI highlights do. A manual pick the AI filter would have
      // scored 0 (e.g. a 2nd-author paper) is still honoured — the scholar chose it
      // deliberately. Skipping this map on the (overwhelmingly common) no-override
      // path keeps the hot profile render off an O(pubs) re-score.
      const scoredPool: ProfilePublication[] = rankablePubs.map((p) => ({
        ...p,
        score: scorePublication(p, "selected_highlights", true, now),
      }));
      highlights = pickManualHighlights(scoredPool, aiHighlights, manualHighlightPmids);
    } else {
      highlights = aiHighlights;
    }

    // Issue #73 — aggregate keywords from this scholar's accepted publications.
    // Operates over `visibleAuthorships` (which includes `publication.meshTerms`
    // via the earlier include) so we don't re-query, and so a suppressed
    // publication contributes no keywords. Excludes Retraction/Erratum types
    // from per-keyword counts unconditionally, ahead of issue #63 fully landing
    // the same exclusion in the publications list.
    const keywords: ProfileKeywords = aggregateKeywords(
      visibleAuthorships.map((a) => ({
        publicationType: a.publication.publicationType,
        publication: { meshTerms: a.publication.meshTerms },
      })),
    );

    // Full publications record: every confirmed authorship, no scholar-centric
    // filter. The year-grouped Publications list is the canonical "papers by
    // this person" record — middle-author and penultimate papers belong here
    // even though they don't surface as Selected highlights (D-13 first/senior
    // filter applies to the highlight surface only).
    //
    // Sort key is `dateAddedToEntrez` for ALL chronological ordering, not the
    // PubMed PubDate `year` — `year` is the journal-issue label (used for
    // bucketing) but `dateAddedToEntrez` is the canonical signal for "when this
    // paper became known" and is the more reliable per-paper sort across edge
    // cases (e-pub-ahead-of-print, missing year, retroactive indexing).
    const publications: ProfilePublication[] = rankablePubs
      .map((p) => ({ ...p, score: 0 }) satisfies ProfilePublication)
      .sort((a, b) => {
        const ad = a.dateAddedToEntrez?.getTime() ?? 0;
        const bd = b.dateAddedToEntrez?.getTime() ?? 0;
        return bd - ad;
      });

    // Issue #162, #193 — three-tier active-appointments order. The Prisma
    // query orders by isPrimary/startDate within each source; a stable
    // secondary pass groups by source tier. Unknown sources sort to the end
    // (?? 99) — defensive when new sources are added without updating this
    // map. To add a tier, insert one entry; nothing else here needs to change.
    const APPOINTMENT_TIER_ORDER: Record<string, number> = {
      ED: 0, // WCM College faculty (LDAP ou=faculty)
      "JENZABAR-GSFACULTY": 1, // Weill Cornell Graduate School (#193)
      "ED-NYP": 2, // NYP affiliates (#162)
    };
    const tier = (s: string) => APPOINTMENT_TIER_ORDER[s] ?? 99;
    const sortedAppointments = [...scholar.appointments]
      // #1323 — historical (`ED-HISTORICAL`) rows never enter the active
      // annotate/collapse pipeline; they surface separately via pastAppointments.
      .filter((a) => a.source !== "ED-HISTORICAL")
      // #160 — drop suppressed appointments before annotate/collapse so a hidden
      // primary can't win the single-visible-primary collapse.
      .filter((a) => !suppressedAppointmentIds.has(a.externalId))
      .sort((a, b) => tier(a.source) - tier(b.source));
    const annotatedAppointments = annotateAppointments(sortedAppointments, now);

    // `nihProfileRow` (#90 — preferred NIH RePORTER profile_id, drives the
    // "View NIH portfolio on RePORTER" link) and `families` (#799 — gated +
    // overlay-filtered Methods-lens rows, [] when the lens flag is off) were both
    // fetched in the cwid-only Promise.all above.

    return {
      cwid: scholar.cwid,
      slug: scholar.slug,
      preferredName: scholar.preferredName,
      roleCategory: scholar.roleCategory,
      postnominal: scholar.postnominal,
      // #2599 — was a raw `${preferredName}, ${postnominal}` concatenation, which
      // bypassed BOTH helpers. This payload has no role carve anywhere upstream:
      // `getScholarFullProfileBySlug` filters only on `deletedAt`/`status`, and
      // `authorizeCvExport` gates on self / superuser / assigned proxy / unit-admin /
      // observer — none of which is a role-category carve. So
      // `POST /api/edit/cv` for an enrolled doctoral student printed
      // "<name>, Doctor of Philosophy" into the WCM CV signature block and the
      // PI line (`lib/edit/cv-export.ts`) — a document the scholar submits.
      //
      // SECOND EFFECT, DELIBERATE: routing through here also applies #201's
      // normalization to the public profile `<h1>` and metadata, so the handful of
      // faculty who record an EARNED degree in full-title form now render
      // "<name>, PhD" rather than "<name>, Doctor of Philosophy". That is #201's
      // original intent, and it is what makes the /edit queues' claim to preview
      // "exactly what an approval will publish" true — until now the queues
      // normalized and the profile did not.
      publishedName: formatPublishedName(
        scholar.preferredName,
        scholar.postnominal,
        scholar.roleCategory,
      ),
      fullName: scholar.fullName,
      primaryTitle: scholar.primaryTitle,
      primaryDepartment: scholar.primaryDepartment,
      departmentSlug: scholar.department?.slug ?? null,
      departmentOfficialName: scholar.department?.officialName ?? null,
      primaryOrgCode: scholar.primaryOrgCode ?? null,
      // Issue #167 — belt-and-suspenders filter for the "Administration"
      // division label. The ED ETL drops Administration at the divCode level
      // (EXCLUDED_DIV_NAMES), so this typically only matters when divCode
      // exists but the joined Division row's name is "Administration" (e.g.
      // a row that pre-dates the ETL filter).
      division:
        scholar.division && scholar.division.name !== "Administration"
          ? scholar.division.name
          : null,
      // A leadership role can also be the display title (EA hierarchy), e.g.
      // "Chief, Health Policy and Economics"; don't print it twice.
      leadershipTitles: leadershipTitles.filter((t) => t !== scholar.primaryTitle),
      // email-visibility-spec § A + Cache-safety — this payload is rendered into
      // the CloudFront PATH-cached profile page, so it MUST be viewer-independent.
      // Bake only the cache-safe email: when the gate is on, `public` survives and
      // `institution`/`none`/null are withheld (gateEmailForViewer with
      // internalViewer=false). `institution` emails are revealed to internal
      // viewers out-of-band via the uncacheable /api/profile/[cwid]/contact-email
      // endpoint (see `contactEmailRevealable`). No-op (raw email) while off.
      email: gateEmailForViewer(
        scholar.email,
        scholar.emailVisibility,
        false,
        isEmailReleaseGateEnabled(),
      ),
      // True when the gate is on and the scholar has an email withheld above
      // because it is not `public` — the Contact card mounts the client reveal
      // island. Covers `institution` (revealed to internal viewers) and `none`
      // (endpoint returns nothing); both fetch so an external viewer cannot tell
      // them apart. Carries no address. False when gate off / public / no email.
      contactEmailRevealable:
        isEmailReleaseGateEnabled() &&
        scholar.email != null &&
        scholar.emailVisibility !== "public",
      identityImageEndpoint: headshotUrl(scholar.cwid, scholar.hasHeadshot),
      hasClinicalProfile: scholar.hasClinicalProfile,
      clinicalProfileUrl: scholar.clinicalProfileUrl,
      orcid: scholar.orcid,
      orcidAuthenticated: scholar.orcidConfirmMethod === "authenticated",
      orcidShown:
        scholar.orcidConfirmMethod === "authenticated" && hiddenSections.has("showOrcid"),
      profileLinks,
      overview: effectiveOverview,
      appointments: collapseToSingleVisiblePrimary(annotatedAppointments).map((a) => ({
        title: a.title,
        organization: a.organization,
        startDate: a.startDate ? a.startDate.toISOString().slice(0, 10) : null,
        endDate: a.endDate ? a.endDate.toISOString().slice(0, 10) : null,
        isPrimary: a.isPrimary,
        isInterim: a.isInterim,
        isActive: a.isActive,
        source: a.source,
      })),
      // #1323 — REVEALED historical appointments only (`ED-HISTORICAL` +
      // showOnProfile). Hidden rows are omitted so this CloudFront PATH-cached
      // payload stays viewer-independent. Sorted by end date descending (most
      // recent first; nulls last). `shouldSuppressPreStart` additionally hides
      // a "Pre-Start Academic" placeholder once the scholar has any OTHER
      // appointment on file — see lib/appointment-artifacts.ts.
      pastAppointments: scholar.appointments
        .filter(
          (a) =>
            a.source === "ED-HISTORICAL" &&
            a.showOnProfile === true &&
            !suppressedAppointmentIds.has(a.externalId) &&
            !shouldSuppressPreStart(a.title, scholar.appointments.length),
        )
        .sort((a, b) => {
          const ae = a.endDate ? a.endDate.getTime() : -Infinity;
          const be = b.endDate ? b.endDate.getTime() : -Infinity;
          return be - ae;
        })
        .map((a) => ({
          title: a.title,
          organization: a.organization,
          startDate: a.startDate ? a.startDate.toISOString().slice(0, 10) : null,
          endDate: a.endDate ? a.endDate.toISOString().slice(0, 10) : null,
          isPrimary: a.isPrimary,
        })),
      // #1568 — self-asserted appointments, in the loader's (sortOrder, createdAt)
      // order. `showOnProfile` is carried so `groupProfileAppointments` applies the
      // hide gate + category split at render; the `@db.Date` columns become
      // `YYYY-MM-DD` like the other appointment dates.
      profileAppointments: scholar.profileAppointments.map((a) => ({
        category: a.category,
        title: a.title,
        organization: a.organization,
        unit: a.unit,
        location: a.location,
        startDate: a.startDate ? a.startDate.toISOString().slice(0, 10) : null,
        endDate: a.endDate ? a.endDate.toISOString().slice(0, 10) : null,
        showOnProfile: a.showOnProfile,
      })),
      // #1760 — honors, already gated to published + shown by the loader query
      // above, so there is nothing left to filter here. `status`/`showOnProfile`
      // are dropped rather than carried: the payload states the honors that
      // render, not the ones that exist.
      honors: scholar.honors.map((h) => ({
        category: h.category,
        name: h.name,
        organization: h.organization,
        year: h.year,
      })),
      // section-visibility — `hideEducation` drops the whole Education section;
      // `hideEducationYears` (#1997) keeps the entries but drops the graduation
      // year (a degree year discloses approximate age). Stripped HERE, at the
      // payload boundary, so the year never reaches the client on the public
      // path — hiding it in JSX would still ship it in the RSC payload. The CV
      // export opts out (`includeHiddenEducationYears`): the hide governs the
      // public profile, not the scholar's own private download.
      educations: hiddenSections.has("hideEducation")
        ? []
        : scholar.educations
            // #160 — drop suppressed education entries from the sidebar.
            .filter((e) => !suppressedEducationIds.has(e.externalId))
            .map((e) => ({
              degree: e.degree,
              institution: e.institution,
              year:
                hiddenSections.has("hideEducationYears") && !opts?.includeHiddenEducationYears
                  ? null
                  : e.year,
              field: e.field,
            })),
      trainings: hiddenSections.has("hideEducation")
        ? []
        : scholar.trainings
            .filter((t) => !suppressedEducationIds.has(t.externalId))
            .map((t) => {
              const hideYears =
                hiddenSections.has("hideEducationYears") && !opts?.includeHiddenEducationYears;
              return {
                type: t.type,
                institution: t.institution,
                specialty: t.specialty,
                yearFrom: hideYears ? null : t.yearFrom,
                yearTo: hideYears ? null : t.yearTo,
              };
            }),
      // Issue #78 — runtime canonicalization fallback. When the stored
      // canonical short is null but the raw matches the current sponsor
      // lookup (e.g. due to alias / normalization additions made after the
      // last ETL run), promote it on the fly. Lets the profile section
      // reflect canonical-lookup updates without re-ingesting.
      // section-visibility — `hideFunding` drops the whole Funding section.
      // #160 — a suppressed grant role drops too. The population rule is shared
      // with the people-index builder (`profileFundingRows`, #2239) so the
      // search card's "N grants" counts exactly the rows this section lists.
      grants: profileFundingRows(scholar.grants, {
        hideFunding: hiddenSections.has("hideFunding"),
        suppressedGrantIds,
      })
            .map((g) => {
              const lowerConfidenceCutoff = new Date(now);
              lowerConfidenceCutoff.setMonth(lowerConfidenceCutoff.getMonth() - 12);
              const pubs = g.publications
                // #356 — drop a publication this scholar has hidden, or one taken
                // down whole, from the grant's publication list too.
                .filter(
                  (gp) =>
                    !isAuthorHidden(suppressions, gp.publication.pmid, scholar.cwid) &&
                    !suppressions.darkPmids.has(gp.publication.pmid),
                )
                .map((gp) => ({
                  pmid: gp.publication.pmid,
                  title: gp.publication.title,
                  journal: gp.publication.journal,
                  year: gp.publication.year,
                  citationCount: gp.publication.citationCount,
                  sourceReporter: gp.sourceReporter,
                  sourceReciterdb: gp.sourceReciterdb,
                  // "Lower confidence" trigger per #85/#86: reciterdb has had this
                  // linkage for 12+ months but RePORTER still hasn't confirmed it.
                  isLowerConfidence:
                    gp.sourceReciterdb &&
                    !gp.sourceReporter &&
                    gp.reciterdbFirstSeen !== null &&
                    gp.reciterdbFirstSeen < lowerConfidenceCutoff,
                }))
                .sort((a, b) => {
                  // Year desc, then citation count desc, then pmid asc for stability.
                  if ((b.year ?? 0) !== (a.year ?? 0)) return (b.year ?? 0) - (a.year ?? 0);
                  if (b.citationCount !== a.citationCount) return b.citationCount - a.citationCount;
                  return a.pmid.localeCompare(b.pmid);
                });
              return {
                title: g.title,
                role: g.role,
                funder: g.funder,
                source: g.source,
                startDate: g.startDate.toISOString().slice(0, 10),
                endDate: g.endDate.toISOString().slice(0, 10),
                isActive: isFundingActive(g.endDate, now),
                awardNumber: g.awardNumber ?? null,
                programType: g.programType,
                primeSponsor: g.primeSponsor ?? canonicalizeSponsor(g.primeSponsorRaw),
                primeSponsorRaw: g.primeSponsorRaw ?? null,
                directSponsor: g.directSponsor ?? canonicalizeSponsor(g.directSponsorRaw),
                directSponsorRaw: g.directSponsorRaw ?? null,
                mechanism: g.mechanism ?? null,
                nihIc: g.nihIc ?? null,
                isSubaward: g.isSubaward,
                // Project-level, keyed on `coreProjectNum(awardNumber) ??
                // accountNumber` via `groupGrantsByProject` — the funding index's
                // key, so the profile can't contradict /search?type=funding.
                isMultiPi: g.externalId !== null && multiPiGrantIds.has(g.externalId),
                coreProjectNum: coreProjectNum(g.awardNumber),
                applId: g.applId ?? null,
                abstract: g.abstract ?? null,
                abstractSource: g.abstractSource ?? null,
                publications: pubs,
              };
            }),
      // Clinical trials (#clinical-trials). Dark unless CLINICAL_TRIALS_SECTION is
      // on: an unflagged env returns [] regardless of the table contents, so the
      // ETL backfill can land before the flag flip without exposing the section.
      // Withdrawn/never-enrolled trials are dropped; the rest sort active-first
      // then by most recent status date.
      clinicalTrials:
        // section-visibility — `hideClinicalTrials` drops the whole section (in
        // addition to the CLINICAL_TRIALS_SECTION dark-launch gate).
        process.env.CLINICAL_TRIALS_SECTION === "on" && !hiddenSections.has("hideClinicalTrials")
          ? scholar.clinicalTrials
              .filter((ct) => !isHiddenTrialStatus(ct.trial.status))
              .map((ct) => ({
                protocolNumber: ct.trial.protocolNumber,
                nctNumber: ct.trial.nctNumber,
                title: ct.trial.title,
                status: ct.trial.status,
                isActive: isActiveTrialStatus(ct.trial.status),
                statusDate: ct.trial.statusDate
                  ? ct.trial.statusDate.toISOString().slice(0, 10)
                  : null,
                phase: ct.trial.phase,
                studyType: ct.trial.studyType,
                principalSponsor: ct.trial.principalSponsor,
                role: ct.role,
                conditions: ct.trial.conditions,
                briefSummary: ct.trial.briefSummary,
                enrollment: ct.trial.enrollment,
                enrichmentSource: ct.trial.enrichmentSource,
              }))
              .sort((a, b) => {
                if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
                return (b.statusDate ?? "").localeCompare(a.statusDate ?? "");
              })
          : [],
      // Dataset deposits (#data-sharing). Dark unless DATA_SHARING_SECTION is
      // on, or the scholar's own `showDatasets` opt-in (env default off since
      // 2026-08-24) — same precedent as clinicalTrials/CLINICAL_TRIALS_SECTION.
      // section-visibility — `hideDatasets` drops the whole section when the
      // env default is on (preserved for that case). A
      // whole-entity suppression (darkIds) drops the deposit for every
      // scholar; a per-contributor suppression (hiddenContributorsById) drops
      // it from just this profile. Sorted by deposit year descending — no
      // active/completed split (nothing in the spec suggests a status
      // dimension for datasets).
      datasets:
        datasetsSectionOn
          ? scholar.datasetDeposits
              .filter(
                (pd) =>
                  !datasetSuppressions.darkIds.has(pd.datasetId) &&
                  !datasetSuppressions.hiddenContributorsById
                    .get(pd.datasetId)
                    ?.has(scholar.cwid),
              )
              .map((pd) => ({
                datasetId: pd.datasetId,
                repository: pd.dataset.repository,
                accessionOrDoi: pd.dataset.accessionOrDoi,
                resourceType: pd.dataset.resourceType,
                dataType: pd.dataset.dataType,
                accessModel: pd.dataset.accessModel,
                depositYear: pd.dataset.depositYear,
                authorPosition: pd.authorPosition,
                confidence: pd.dataset.confidence,
                title: pd.dataset.title,
                description: pd.dataset.description,
                creators: Array.isArray(pd.dataset.creators) ? (pd.dataset.creators as string[]) : null,
                publisher: pd.dataset.publisher,
                trialPhase: pd.dataset.trialPhase,
                trialStatus: pd.dataset.trialStatus,
                trialConditions: Array.isArray(pd.dataset.trialConditions)
                  ? (pd.dataset.trialConditions as string[])
                  : null,
              }))
              .sort((a, b) => (b.depositYear ?? 0) - (a.depositYear ?? 0))
          : [],
      // CTL available technologies. Dark unless AVAILABLE_TECHNOLOGIES_SECTION is
      // on: an unflagged env returns [] regardless of the table contents, so the
      // ETL seed can land before the flag flip without exposing the section.
      // Ordering comes from the query (title asc).
      // section-visibility — `hideTechnologies` drops the whole section (in
      // addition to the AVAILABLE_TECHNOLOGIES_SECTION dark-launch gate), the
      // same precedent as `hideClinicalTrials`. The /edit read-only mirror is
      // NOT hide-gated, so the scholar can still un-hide.
      technologies:
        process.env.AVAILABLE_TECHNOLOGIES_SECTION === "on" &&
        !hiddenSections.has("hideTechnologies")
          ? scholar.technologies.map((t) => ({
              reference: t.reference,
              title: t.title,
              url: t.url,
              patentStatus: t.patentStatus,
              // `pmids` is a Json column; narrow it here rather than trusting the
              // shape. The ETL validates every entry as /^\d{6,9}$/, and the guard
              // repeats it so a hand-edited row can't put junk into a PubMed href.
              pmids: Array.isArray(t.pmids)
                ? t.pmids.filter((p): p is string => typeof p === "string" && /^\d{6,9}$/.test(p))
                : [],
              overview: t.overview,
              hasPocData: t.hasPocData,
            }))
          : [],
      // News mentions. Dark unless NEWS_MENTIONS_SECTION is on; `hideNews` drops
      // the whole section (same precedent as `hideTechnologies`). The query
      // already filtered to published + per-row-visible rows.
      news:
        process.env.NEWS_MENTIONS_SECTION === "on" && !hiddenSections.has("hideNews")
          ? scholar.newsMentions.filter((n) => n.outlet === null).map(toNewsRow)
          : [],
      // Clips share the table (and `hideNews`) but render in their own section.
      mediaHighlights:
        process.env.MEDIA_HIGHLIGHTS_SECTION === "on" && !hiddenSections.has("hideNews")
          ? toClipStories(
              scholar.newsMentions.flatMap((n) => (n.outlet === null ? [] : [{ ...n, outlet: n.outlet }])),
            )
          : [],
      keywords,
      // section-visibility — `hideMethods` drops the Methods & Tools lens from the
      // (cached) payload. DISPLAY-ONLY: the Overview generator's methods facts are
      // driven by `family_suppression_overlay`, not this, so they are untouched.
      families: hiddenSections.has("hideMethods") ? [] : families,
      disclosures: scholar.coiActivities.map((c) => ({
        entity: c.entity,
        activityType: c.activityType,
        value: c.value,
        activityRelatesTo: c.activityRelatesTo,
        activityGroup: c.activityGroup,
        description: c.description,
      })),
      highlights,
      publications,
      // section-visibility — `hidePostdocMentor` drops the sidebar mentor card.
      postdoctoralMentor: hiddenSections.has("hidePostdocMentor")
        ? null
        : scholar.postdoctoralMentor &&
            scholar.postdoctoralMentor.deletedAt === null &&
            scholar.postdoctoralMentor.status === "active"
          ? {
              cwid: scholar.postdoctoralMentor.cwid,
              slug: scholar.postdoctoralMentor.slug,
              // #2599 — the sibling of `publishedName` above, and the same
              // exposure: the only gate here is deletedAt/status, so a hidden
              // identity class DOES reach this card (the `roleCategory` field
              // below exists precisely so the view can render it as plain text
              // rather than a link). Route it through the same helper.
              publishedName: formatPublishedName(
                scholar.postdoctoralMentor.preferredName,
                scholar.postdoctoralMentor.postnominal,
                scholar.postdoctoralMentor.roleCategory,
              ),
              primaryTitle: scholar.postdoctoralMentor.primaryTitle ?? null,
              identityImageEndpoint: headshotUrl(
                scholar.postdoctoralMentor.cwid,
                scholar.postdoctoralMentor.hasHeadshot,
              ),
              roleCategory: scholar.postdoctoralMentor.roleCategory,
            }
          : null,
      nihReporterProfileId: nihProfileRow?.nihProfileId ?? null,
      // section-visibility — `hideCenters` drops the sidebar Centers card.
      centers: hiddenSections.has("hideCenters") ? [] : centers,
      hiddenSections: [...hiddenSections],
    };
  },
);

/**
 * Slugs of all active, non-deleted, non-suppressed scholars — used by Next.js
 * `generateStaticParams` to enumerate the profile pages for ISR.
 */
export async function getActiveScholarSlugs(): Promise<string[]> {
  const rows = await prisma.scholar.findMany({
    where: { deletedAt: null, status: "active" },
    select: { slug: true },
  });
  return rows.map((r) => r.slug);
}

/**
 * Slim projection for OG image route (Phase 5 / SEO-03).
 * Returns null for deleted or inactive scholars (404 from OG route).
 * Used by app/og/scholars/[slug]/route.tsx — keep query minimal because
 * route runs per social-share request.
 */
export async function getScholarOgData(slug: string): Promise<{
  preferredName: string;
  primaryTitle: string | null;
  primaryDepartment: string | null;
  primaryOrgCode: string | null;
  slug: string;
  roleCategory: string | null;
} | null> {
  const row = await prisma.scholar.findFirst({
    where: { slug, deletedAt: null, status: "active" },
    select: {
      slug: true,
      preferredName: true,
      primaryTitle: true,
      primaryDepartment: true,
      primaryOrgCode: true,
      roleCategory: true,
    },
  });
  return row ?? null;
}

/**
 * Schema.org Person JSON-LD for a loaded profile. Single source of truth for
 * the field mapping — consumed by the on-page <script type="application/ld+json">
 * (components/profile/profile-view.tsx) and the standalone `/{slug}/jsonld`
 * endpoint (app/(public)/[slug]/jsonld/route.ts) so the two can't drift.
 */
export function buildProfileJsonLd(profile: ProfilePayload): Record<string, unknown> {
  return buildPersonJsonLd({
    slug: profile.slug,
    preferredName: profile.publishedName,
    primaryTitle: profile.primaryTitle ?? null,
    primaryDepartment: profile.primaryDepartment ?? null,
    overview: profile.overview ?? null,
    identityImageEndpoint: profile.identityImageEndpoint,
    clinicalProfileUrl: profile.clinicalProfileUrl ?? null,
    orcid: profile.orcid ?? null,
    externalProfileUrls: Object.values(profile.profileLinks ?? {}),
    keywords: profile.keywords.keywords,
    // #684 — bare (postnominal-free) name drives givenName/familyName +
    // alternateName; the postnominal becomes honorificSuffix.
    nameParts: profile.preferredName,
    honorificSuffix: profile.postnominal ?? null,
  });
}

/**
 * Spec line 134-136 sparse-profile threshold:
 *   no overview AND fewer than 3 publications AND no active grants
 * Returns true when the "This profile is being populated" affordance should display.
 */
export function isSparseProfile(p: ProfilePayload): boolean {
  const noOverview = !p.overview || p.overview.trim().length === 0;
  const fewPubs = p.publications.length < 3;
  const noActiveGrants = !p.grants.some((g) => g.isActive);
  return noOverview && fewPubs && noActiveGrants;
}
