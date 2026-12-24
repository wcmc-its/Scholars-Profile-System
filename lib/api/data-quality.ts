/**
 * The shared scholar-roster query behind TWO pages that both sort by
 * prominence + leadership: `/edit/profiles` ("Profiles" — headshot/overview
 * gaps, Status, everyone who can see Profiles) and `/edit/coi` ("COI" —
 * pending conflict-of-interest review, superuser-only). One query engine,
 * one candidate set per request; each PAGE decides which columns to render
 * and sanitizes `gap`/`overviewAge` down to the values that make sense for
 * it (see the module doc comments on both pages) — a stray `?gap=has-coi` on
 * Profiles, or `?gap=no-headshot` on COI, must not narrow the row set by a
 * dimension that page doesn't show, or it leaks that dimension's data through
 * which rows come back even with the column withheld.
 *
 * Computes each in-scope scholar's gaps (headshot / overview presence +
 * freshness), pending-COI counts, and the roster "prominence" score
 * (`lib/api/prominence.ts`), sorts by leadership tier + prominence, and
 * paginates. Read-only; the page deep-links each row into the existing
 * per-scholar edit surface.
 *
 * Two paths, one order (#2596):
 *  - DB path (`loadRosterFromDb`): when every in-scope scholar has a stored
 *    `rosterProminence` / `rosterLeadershipTier` (written nightly by
 *    `etl:roster-prominence`), the database sorts and pages
 *    (`loadRosterOrderPage`), the summary counts and the total are `COUNT`s,
 *    and only the page's rows and aggregates are read.
 *  - In-app path (`computeDataQualityEntries`): the original whole-roster load,
 *    scored live and sorted with the same `compareRosterOrder`. Used whenever
 *    any in-scope scholar is still unscored: before the nightly has ever run
 *    in an environment, or for a scholar created since the last run.
 *
 * Authorization/scope is the page's responsibility to *resolve* (via
 * `loadDataQualityScope`), but the scope MUST live in the query (so the UI is
 * never the boundary) — `opts.scope` does exactly that.
 *
 * Aggregates (chairs, chiefs, PI-grant counts, COI counts) are read GROUPED BY
 * cwid across the whole table and joined to the candidate set in-app, rather
 * than with an `in: [thousands of cwids]` clause — the candidate set can be
 * every active scholar for a superuser, and the grouped aggregates are each
 * one bounded query. (That is the in-app path; the DB path reads them `IN` the
 * page's cwids only, at most `MAX_LIMIT` or the export cap.)
 *
 * Server-only by construction (uses Prisma) — no `server-only` import so it
 * loads under vitest with a fake client, matching `edit-roster.ts`.
 */
import { toCsv } from "@/lib/csv";
import { PI_ROLES } from "@/lib/funding-roles";
import { byCareerStage, formatRoleCategory } from "@/lib/role-display";
import {
  DEPARTMENT_CHAIR_ROLE_KEY,
  DEPARTMENT_DIRECTOR_ROLE_KEY,
  DIVISION_CHIEF_ROLE_KEY,
} from "@/lib/org-unit-roles";
import type { EditRosterUnitFilter } from "@/lib/api/edit-roster";
import {
  classifyLeadership,
  compareRosterOrder,
  hasUnscoredRoster,
  loadCenterDirectors,
  loadRosterOrderPage,
  scoreProminence,
} from "@/lib/api/prominence";
import { buildScholarNameClauses } from "@/lib/api/scholar-name-search";
import type { DataQualityScope } from "@/lib/edit/data-quality";
import {
  FUNDING_PARAM,
  type FundingFilter,
  fundingScholarWhere,
  parseFunding,
} from "@/lib/edit/funding-filter";
import type { Prisma, PrismaClient } from "@/lib/generated/prisma/client";
import { INVITED_ROLE_KEY } from "@/lib/org-unit-roles";
import {
  decodeUnitValues,
  isCurrentCenterMembership,
  loadSelectedDivisionRosterCwids,
  parsePersonFilter,
  parseUnitValue,
  personFilterWhere,
  unitCodes,
  utcToday,
} from "@/lib/edit/person-filter";
import {
  collegeCodesFor,
  cornellCollegeName,
  foldCollege,
  institutionDisplayName,
  ITHACA_INSTITUTION_CODE,
  NO_COLLEGE,
  NO_COLLEGE_LABEL,
  OTHER_CORNELL_UNITS,
  OTHER_CORNELL_UNITS_LABEL,
} from "@/lib/institutions";

/** The Prisma surface this loader reads — a `db.read` client satisfies it. */
export type DataQualityClient = Pick<
  PrismaClient,
  | "scholar"
  | "scholarIdentityLink"
  | "department"
  | "division"
  | "center"
  | "grant"
  | "coiGapCandidate"
  | "fieldOverride"
  | "centerMembership"
  | "divisionMembership"
  | "overviewProvenance"
  | "orgUnitRoleAssignment"
  // `orcid: "ask"` only: the ORCID queue's open suggestions.
  | "orcidCandidate"
  | "orcidCandidateEvidence"
  | "orcidDismissal"
  | "orcidPairSeen"
  | "publicationAuthor"
  | "unitAdmin"
>;

/** A single org-unit filter (department / division / center / institution);
 *  reused from the Profiles roster so the encoding stays consistent. */
export type { EditRosterUnitFilter };

/** Grant `role` values that count as a principal-investigator role ("times as PI").
 *  PI-Subaward is still PI (on a subaward). Co-PI is InfoEd's NON-CONTACT PD/PI —
 *  the other principal investigator on an NIH multiple-PI (MPI) award, not a
 *  junior "co-" role. Co-I / Key Personnel are NOT PI. (Source: `Grant.role`, #78.)
 *
 *  Re-exported, not redeclared: `lib/funding-roles.ts` is the single vocabulary.
 *  The named export stays because this module's own queries consume it. */
export { PI_ROLES };

/** #536 hidden identity classes — not publicly displayed; mirrors
 *  `isPubliclyDisplayed` in `lib/eligibility.ts`. Excluded when the viewer turns
 *  the hidden-scholars filter off (the roster defaults to including them). */
const HIDDEN_ROLES = ["doctoral_student", "doctoral_student_md", "affiliate_alumni"] as const;

/**
 * The prominence weights, the leadership tiers and the title heuristic moved to
 * `lib/api/prominence.ts` when the news-approval queue needed to sort by the same
 * score — one definition, so tuning a weight can't leave two surfaces ranking
 * differently. This module still owns the whole-roster READS (grouped aggregates
 * across the entire table, see the module doc comment); only the arithmetic moved.
 *
 * Re-exported, not redeclared: importers of this module (and the roster's own
 * `tests/unit/data-quality-loader.test.ts`) keep the path they already use.
 */
export { LEADERSHIP_TIER, classifyLeadership } from "@/lib/api/prominence";

const MS_PER_YEAR = 365.25 * 24 * 60 * 60 * 1000;

/**
 * Classify an overview's freshness (#6), agreeing with the #1077 edit surface:
 *  - "never"    — no overview at all
 *  - "imported" — a bio exists but has NO OverviewProvenance row (still the VIVO
 *                 seed, never edited in /edit) → no genuine last-edited date
 *  - "lt1yr"/"1to2yr"/"gt2yr" — edited in /edit; bucketed by the provenance date
 * `Scholar.overviewUpdatedAt` is dormant (never written) so it is NOT used.
 *
 * #2212 — `updatedAt` here is `OverviewProvenance.updatedAt`, the date the bio
 * was last saved IN /edit. It is NOT content age: the /edit clock started in
 * 2026, so `gt2yr` cannot match until 2028, and a never-edited seed classifies
 * as "imported" rather than into any age bucket. That is correct, and "imported"
 * — not "gt2yr" — is the stale-overview stratum (`docs/qa/launch-data-qa.md`
 * §1). Do NOT paper over it by falling back to `Scholar.overviewUpdatedAt`:
 * every seeded row holds the same corpus-LOAD date, so that fallback would
 * classify all 552 as freshly edited. There is no true authored date upstream.
 */
function classifyOverview(
  hasOverview: boolean,
  updatedAt: Date | string | null | undefined,
  now: number,
): { overviewState: OverviewState; overviewUpdatedAt: string | null } {
  if (!hasOverview) return { overviewState: "never", overviewUpdatedAt: null };
  if (!updatedAt) return { overviewState: "imported", overviewUpdatedAt: null };
  const d = updatedAt instanceof Date ? updatedAt : new Date(updatedAt);
  if (Number.isNaN(d.getTime())) return { overviewState: "imported", overviewUpdatedAt: null };
  const ageYears = (now - d.getTime()) / MS_PER_YEAR;
  const state: OverviewState = ageYears < 1 ? "lt1yr" : ageYears < 2 ? "1to2yr" : "gt2yr";
  return { overviewState: state, overviewUpdatedAt: d.toISOString() };
}

export type HeadshotState = "present" | "missing" | "unknown";

/** Overview-freshness bucket (#6); see `classifyOverview`. */
export type OverviewState = "never" | "imported" | "lt1yr" | "1to2yr" | "gt2yr";
/** The "overview last updated" filter — "all" plus the freshness buckets.
 *  Profiles-only; the COI page never parses this (module doc comment). */
export type OverviewAgeFilter = "all" | OverviewState;

/** "no-headshot"/"no-overview" are Profiles-only; "has-coi" is COI-page-only.
 *  Each page sanitizes the value down to the subset that applies to it before
 *  it ever reaches this module — see the module doc comment. */
export type DataQualityGapFilter = "all" | "no-headshot" | "no-overview" | "has-coi";

/** One row in the roster table. Plain-serializable (crosses to a client UI). */
export type DataQualityEntry = {
  cwid: string;
  slug: string;
  name: string;
  title: string | null;
  /** Department name, falling back to division; null when neither is set. */
  unit: string | null;
  roleCategory: string | null;
  isChair: boolean;
  isChief: boolean;
  /** Leadership display label for the row/CSV ("Dean", "Associate Dean",
   *  "Provost", "Chair", "Chief", …) or null. */
  leadership: string | null;
  /** Leadership sort tier: 0 THE Dean, then the EA ladder 1–12, 13 none. */
  leadershipTier: number;
  /** True when the profile is publicly visible (`status === 'active'`); false
   *  when it is suppressed (self or admin). Drives the Visible / Hidden chip. */
  isVisible: boolean;
  /** "present" | "missing" | "unknown" (not yet probed by etl:headshot).
   *  Profiles-only. */
  headshot: HeadshotState;
  /** ISO time etl:headshot last got a definitive answer (#2264); null = never.
   *  An indeterminate probe never stamps it, so a verdict can be old. Profiles-only. */
  headshotCheckedAt: string | null;
  /** Profiles-only. */
  hasOverview: boolean;
  /** ISO date the overview was last edited in /edit; null when imported/never.
   *  Profiles-only. */
  overviewUpdatedAt: string | null;
  /** Overview freshness bucket (#1077 parity). Profiles-only. */
  overviewState: OverviewState;
  /** Pending COI-review counts. COI-page-only — Profiles must never render
   *  these (see the Profiles page's own doc comment on why `gap` is sanitized
   *  server-side, not just hidden in the UI). */
  pendingCoiHigh: number;
  pendingCoiMedium: number;
  prominence: number;
  /** The ORCID iD on file (`scholar.orcid`), or null. Profiles-only. */
  orcid?: string | null;
  /** The person confirmed that iD in Scholars (`orcidConfirmedAt`). Profiles-only. */
  orcidConfirmed?: boolean;
  /** Cornell college code of a Cornell Ithaca row (`scholar.collegeCode`), or null. Profiles-only. */
  collegeCode?: string | null;
  /** Deep link into the scholar's edit surface (the edit page enforces authz). */
  editHref: string;
};

/** The Profiles roster's ORCID filter (`?orcid=`): no iD on file; `ask`, no iD
 *  and nothing in the ORCID queue to review either, so someone has to ask them; or
 *  an iD on file that the person has not confirmed. */
export const ORCID_FILTERS = ["missing", "ask", "unconfirmed"] as const;
export type OrcidFilter = (typeof ORCID_FILTERS)[number];

export type DataQualityOptions = {
  /** Resolved viewer scope (`loadDataQualityScope`). */
  scope: DataQualityScope;
  /** Name / CWID substring search (#3); trimmed, empty = no filter. */
  query?: string;
  /** Person-type (roleCategory) multi-select (#4); raw DB values. Empty = no filter. */
  roleCategories?: readonly string[];
  /** Org-unit multi-select (#5): the RAW `unit` values (`dept:CODE` …), OR'd
   *  together. Given but none decode → match nothing (`personFilterWhere`). */
  unitValues?: readonly string[];
  /** Gap-type filter; defaults to "all". Each caller sanitizes this to the
   *  subset of `DataQualityGapFilter` that applies to it (module doc comment)
   *  — an unsanitized value would filter the row set by a dimension that
   *  page's columns never show, leaking that dimension's data anyway. */
  gap?: DataQualityGapFilter;
  /** Overview-freshness filter (#6); defaults to "all". Profiles-only — the
   *  COI page never sets this. */
  overviewAge?: OverviewAgeFilter;
  /** Include #536 hidden identity classes (doctoral students / alumni). Default
   *  true; ignored when a specific person-type is chosen. */
  includeHidden?: boolean;
  /** Only suppressed (not publicly visible) profiles. Profiles-only. */
  hiddenOnly?: boolean;
  /** Leave suppressed profiles out: the people `/edit/orcid-coverage` counts
   *  (`COUNTED_STATUS_WHERE`). Profiles-only. */
  visibleOnly?: boolean;
  /** ORCID filter (`OrcidFilter`). Profiles-only. */
  orcid?: OrcidFilter;
  /** Awards (`lib/edit/funding-filter.ts`). Profiles-only. */
  funding?: FundingFilter;
  /** Rank multi-select (ORed); see `RANK_WHERE`. Empty = no filter. */
  ranks?: readonly RankFilter[];
  /** Page size (default 50, capped at 200). */
  limit?: number;
  /** Page offset (default 0). */
  offset?: number;
};

/** Gap counts across the in-scope, filtered (pre-gap-filter) set — for summary
 *  chips. Both pages get the full set back; each renders only its own slice. */
export type DataQualityCounts = {
  /** Scholars in scope after person-type/department/hidden filters (pre gap filter). */
  inScope: number;
  missingHeadshot: number;
  missingOverview: number;
  withCoi: number;
};

export type DataQualityResult = {
  entries: DataQualityEntry[];
  /** Total matching ALL filters incl. the gap filter (drives pagination). */
  total: number;
  counts: DataQualityCounts;
};

/** Rank facet values, highest first. */
export const RANK_FILTERS = ["professor", "associate", "assistant", "instructor"] as const;
export type RankFilter = (typeof RANK_FILTERS)[number];
const RANK_LABELS: Record<RankFilter, string> = {
  professor: "Professor",
  associate: "Associate Professor",
  assistant: "Assistant Professor",
  instructor: "Instructor / Lecturer",
};
/** Person types the Rank facet supersedes (hidden from the Person type facet). */
const RANK_SUBSUMED_TYPES = ["instructor", "lecturer"] as const;

/** Where a page has no Rank facet (`/edit/orcid-coverage`), the hidden
 *  instructor / lecturer types count as full-time faculty, so the Person type
 *  options add up to the page's total (Paul, 2026-12-18). */
export function foldRankType(roleCategory: string | null): string | null {
  return roleCategory !== null && (RANK_SUBSUMED_TYPES as readonly string[]).includes(roleCategory)
    ? "full_time_faculty"
    : roleCategory;
}

const titleContainsAny = (words: readonly string[]): Prisma.ScholarWhereInput => ({
  professorialRank: null,
  OR: words.flatMap((w) => [
    { primaryTitle: { contains: w } },
    { edPrimaryTitle: { contains: w } },
  ]),
});

/**
 * Rank. The three professorial ranks come from `Scholar.professorialRank` (the
 * ASMS-authoritative ED rank leaf, `lib/faculty-rank.ts`). ED has no rank leaf
 * for Instructor / Lecturer and the person type buries most of them under
 * full-time / affiliated faculty, so those two match on title — only for
 * scholars with no professorial rank, so "Professor; Lecturer in X" stays a
 * Professor. MySQL's default collation makes `contains` case-insensitive.
 */
const RANK_WHERE: Record<RankFilter, Prisma.ScholarWhereInput> = {
  professor: { professorialRank: "Professor" },
  associate: { professorialRank: "Associate Professor" },
  assistant: { professorialRank: "Assistant Professor" },
  // One rank: both are non-professorial teaching titles (27 Lecturers in prod).
  instructor: titleContainsAny(["Instructor", "Lecturer"]),
};

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

function nonEmpty(s: string | null | undefined): boolean {
  return typeof s === "string" && s.trim().length > 0;
}

/** Tag-stripped, whitespace-collapsed first ~300 chars (the card clamps to 3 lines). */
function excerpt(html: string | null | undefined): string | null {
  if (!nonEmpty(html)) return null;
  const text = html!.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, 300) : null;
}

/** One current appointment for the roster hover card. */
export type RosterTitle = { title: string; organization: string; isPrimary: boolean };

/**
 * Current appointments (primary first) for ONE roster page's cwids — the hover
 * card's "Titles". Separate from the roster loader so the ~9k-row prominence
 * pass never reads appointments. Historical ED rows are excluded.
 */
export async function loadRosterTitles(
  cwids: readonly string[],
  client: Pick<PrismaClient, "appointment">,
): Promise<Record<string, RosterTitle[]>> {
  if (cwids.length === 0) return {};
  const today = new Date();
  const rows = await client.appointment.findMany({
    where: {
      cwid: { in: [...cwids] },
      source: { not: "ED-HISTORICAL" },
      OR: [{ endDate: null }, { endDate: { gte: today } }],
    },
    select: { cwid: true, title: true, organization: true, isPrimary: true },
    orderBy: [{ isPrimary: "desc" }, { title: "asc" }],
  });
  const out: Record<string, RosterTitle[]> = {};
  for (const r of rows) {
    (out[r.cwid] ??= []).push({ title: r.title, organization: r.organization, isPrimary: r.isPrimary });
  }
  return out;
}

/** Everything the /edit scholar hover card shows, for one cwid. */
export type ScholarCard = {
  cwid: string;
  name: string;
  slug: string;
  isVisible: boolean;
  hasHeadshot: boolean;
  /** Already release-gated for an internal viewer; `null` = withheld or none. */
  email: string | null;
  personType: string | null;
  titles: RosterTitle[];
  hasOverview: boolean;
  /** ISO date of the last /edit save; `null` + hasOverview = imported seed. */
  overviewUpdatedAt: string | null;
  overviewExcerpt: string | null;
};

/**
 * One scholar's hover card — the per-cwid twin of the roster's card fields
 * (same override-wins overview, same provenance date, same current titles).
 * `null` for an unknown or deleted cwid.
 */
export async function loadScholarCard(
  cwid: string,
  client: Pick<PrismaClient, "scholar" | "fieldOverride" | "overviewProvenance" | "appointment">,
  gateEmail: (email: string | null, visibility: string | null) => string | null,
): Promise<ScholarCard | null> {
  const [s, override, prov, titles] = await Promise.all([
    client.scholar.findFirst({
      where: { cwid, deletedAt: null },
      select: {
        cwid: true,
        preferredName: true,
        slug: true,
        status: true,
        hasHeadshot: true,
        email: true,
        emailVisibility: true,
        roleCategory: true,
        overview: true,
      },
    }),
    client.fieldOverride.findFirst({
      where: { entityType: "scholar", entityId: cwid, fieldName: "overview" },
      select: { value: true },
    }),
    client.overviewProvenance.findUnique({ where: { cwid }, select: { updatedAt: true } }),
    loadRosterTitles([cwid], client),
  ]);
  if (!s) return null;
  const overview = nonEmpty(override?.value) ? override!.value : s.overview;
  return {
    cwid: s.cwid,
    name: s.preferredName,
    slug: s.slug,
    isVisible: s.status === "active",
    hasHeadshot: s.hasHeadshot === true,
    email: gateEmail(s.email, s.emailVisibility),
    personType: formatRoleCategory(s.roleCategory),
    titles: titles[cwid] ?? [],
    hasOverview: nonEmpty(overview),
    overviewUpdatedAt: prov?.updatedAt.toISOString() ?? null,
    overviewExcerpt: excerpt(overview),
  };
}

/**
 * Build the candidate `where`: in-scope, non-deleted scholars (both visible and
 * suppressed — the Status column shows which), with the optional name/CWID
 * search, person-type, org-unit, and hidden-roles filters applied. Each
 * independent OR-group is pushed as its own element of `AND` so the groups
 * compose without clobbering one another.
 *
 * `filterCenterCwids` = members of the SELECTED center units (#5 filter);
 * `scopeCenterCwids` = members of the viewer's GRANTED center units (scope);
 * `scopeRosterCwids` = manual DIVISION-roster members of the viewer's granted
 * divisions (scope) — see the module-level note on `scopeRosterCwids` in
 * `computeDataQualityEntries` for why this must be unioned in;
 * `filterRosterCwids` = hand-added members of the SELECTED divisions (a `div:`
 * filter matches them too, `lib/edit/person-filter.ts`).
 */
/** The Cornell University institution IS the Cornell Ithaca rows: a request
 *  about it (the viewer's scope, or an `inst:` filter) admits them, and nothing
 *  else does. Shared with `/edit/orcid-coverage`, which must read those rows to
 *  count them. */
export function asksForIthaca(scope: DataQualityScope, unitValues: readonly string[] = []): boolean {
  return (
    (scope.all === false && (scope.institutionCodes ?? []).includes(ITHACA_INSTITUTION_CODE)) ||
    (scope.all === false && (scope.collegeCodes ?? []).length > 0) ||
    unitValues.includes(`inst:${ITHACA_INSTITUTION_CODE}`) ||
    unitValues.some((u) => u.startsWith("college:"))
  );
}

/** Not suppressed: an active WCM profile, or a Cornell Ithaca row (always
 *  `external`). The population `/edit/orcid-coverage` counts. */
export const COUNTED_STATUS_WHERE: Prisma.ScholarWhereInput = {
  OR: [{ status: "active" }, { campus: "ithaca", status: "external" }],
};

function buildWhere(
  opts: DataQualityOptions,
  scopeCenterCwids: readonly string[],
  filterCenterCwids: readonly string[],
  scopeRosterCwids: readonly string[],
  filterRosterCwids: readonly string[] = [],
  /** `orcid: "ask"`: the people with an open suggestion in the ORCID queue. */
  suggestedCwids: readonly string[] = [],
): Prisma.ScholarWhereInput {
  const and: Prisma.ScholarWhereInput[] = [];
  // WCM rows only, except when the request is about the Cornell University
  // institution (the viewer's scope, or an `inst:` filter): that institution
  // IS the Cornell Ithaca rows, so they are admitted, and only through it. A
  // superuser's unfiltered roster stays WCM-only.
  const ithaca = asksForIthaca(opts.scope, opts.unitValues);
  const where: Prisma.ScholarWhereInput = ithaca
    ? { deletedAt: null }
    : { deletedAt: null, campus: "wcm" };
  if (ithaca) {
    and.push({
      OR: [{ campus: "wcm" }, { campus: "ithaca", primaryOrgCode: ITHACA_INSTITUTION_CODE }],
    });
  }

  // Name / CWID free-text search (#3) — each whitespace token is its own AND
  // clause so it never clobbers the scope / unit / hidden-roles OR groups, and
  // a multi-word "First Last" query matches regardless of a stored middle name.
  const q = opts.query?.trim();
  if (q) and.push(...buildScholarNameClauses(q));

  // Person-type (#4) and org-unit (#5) multi-selects — the shared rule
  // (`lib/edit/person-filter.ts`). An explicit type selection governs; the
  // hidden-roles toggle is then moot (the viewer asked for exactly these types).
  // Units OR together; centers were pre-resolved to current-member cwids by the
  // caller; selected units that resolve to nothing match nothing.
  const person = personFilterWhere(
    { types: [...(opts.roleCategories ?? [])], unitValues: [...(opts.unitValues ?? [])] },
    filterCenterCwids,
    filterRosterCwids,
  );
  if (person.roleCategory) {
    where.roleCategory = person.roleCategory;
  } else if (opts.includeHidden === false) {
    // Exclude hidden identity classes but KEEP nulls (fail-open display, #536).
    and.push({ OR: [{ roleCategory: null }, { roleCategory: { notIn: [...HIDDEN_ROLES] } }] });
  }
  if (person.unit) and.push(person.unit);
  if (opts.hiddenOnly) where.status = { not: "active" };
  if (opts.visibleOnly) and.push(COUNTED_STATUS_WHERE);
  // Plain column predicates, so the DB-paged path counts and pages them.
  if (opts.orcid === "missing") where.orcid = null;
  else if (opts.orcid === "ask") {
    where.orcid = null;
    and.push({ cwid: { notIn: [...suggestedCwids] } });
  } else if (opts.orcid === "unconfirmed") {
    where.orcid = { not: null };
    where.orcidConfirmedAt = null;
  }
  const funding = fundingScholarWhere(opts.funding ?? "all");
  if (funding) and.push(funding);
  if (opts.ranks && opts.ranks.length > 0) and.push({ OR: opts.ranks.map((r) => RANK_WHERE[r]) });

  if (opts.scope.all === false) {
    const scopeOr: Prisma.ScholarWhereInput[] = [];
    if (opts.scope.unitCodes.length > 0) {
      scopeOr.push({ deptCode: { in: opts.scope.unitCodes } });
      scopeOr.push({ divCode: { in: opts.scope.unitCodes } });
    }
    const scopeMembershipCwids = [...new Set([...scopeCenterCwids, ...scopeRosterCwids])];
    if (scopeMembershipCwids.length > 0) scopeOr.push({ cwid: { in: scopeMembershipCwids } });
    // Institution scope is a scholar column (ED primary organization), no expansion.
    const institutionCodes = opts.scope.institutionCodes ?? [];
    if (institutionCodes.length > 0) scopeOr.push({ primaryOrgCode: { in: institutionCodes } });
    // College scope: that college's Cornell Ithaca rows only. The campus guard is
    // the point (a WCM row never matches), and no-college rows are never in it.
    const collegeCodes = opts.scope.collegeCodes ?? [];
    if (collegeCodes.length > 0) {
      scopeOr.push({
        campus: "ithaca",
        primaryOrgCode: ITHACA_INSTITUTION_CODE,
        collegeCode: { in: collegeCodesFor(collegeCodes) },
      });
    }
    // Empty scope → match nothing (the route forbids this case before we get here,
    // but be safe rather than returning everyone).
    and.push(scopeOr.length > 0 ? { OR: scopeOr } : { cwid: { in: [] } });
  }

  if (and.length > 0) where.AND = and;
  return where;
}

/**
 * The candidate `where` for `opts` (scope + every filter except `gap` /
 * `overviewAge`, which need derived per-scholar state): the membership
 * pre-reads `buildWhere` needs, then `buildWhere`. Shared by both paths.
 */
export async function resolveCandidateWhere(
  opts: DataQualityOptions,
  client: Omit<
    DataQualityClient,
    "department" | "center" | "grant" | "coiGapCandidate" | "fieldOverride" | "overviewProvenance" | "orgUnitRoleAssignment"
  >,
): Promise<Prisma.ScholarWhereInput> {
  // Manual DIVISION-roster membership, viewer's granted divisions only. Amendment
  // 4 derives a scholar's editable units as deptCode ∪ divCode ∪ `DivisionMembership`
  // (`lib/edit/unit-scholar-authz.ts`), so a roster-only member IS editable by
  // that division's admin — but the deptCode/divCode column match in `buildWhere`
  // cannot see them. Without this the roster would under-list people the
  // per-scholar editor still lets an admin open (the exact drift `loadEditRoster`
  // fixed pre-merge — see its retired doc comment history). Passing the whole
  // `unitCodes` set (department codes included) is harmless: a department code
  // never appears as a `divisionCode`.
  const scopeRosterCwids =
    opts.scope.all === false && opts.scope.unitCodes.length > 0
      ? await client.divisionMembership
          .findMany({
            where: { divisionCode: { in: opts.scope.unitCodes } },
            select: { cwid: true },
          })
          .then((rows) => [...new Set(rows.map((r) => r.cwid))])
      : [];

  // Center membership expands to member cwids (a center scopes by membership, not
  // a scholar column) for BOTH the viewer's granted scope and a selected center
  // *filter* (#5) — read in one query, partitioned in-app.
  const scopeCenterCodes =
    opts.scope.all === false ? opts.scope.centerCodes : [];
  const filterCenterCodes = unitCodes(decodeUnitValues(opts.unitValues ?? []), "center");
  const allCenterCodes = [...new Set([...scopeCenterCodes, ...filterCenterCodes])];

  let scopeCenterCwids: string[] = [];
  let filterCenterCwids: string[] = [];
  if (allCenterCodes.length > 0) {
    const today = utcToday();
    const rows = await client.centerMembership.findMany({
      where: { centerCode: { in: allCenterCodes } },
      select: { cwid: true, centerCode: true, startDate: true, endDate: true, membershipRoleKey: true },
    });
    const scopeSet = new Set(scopeCenterCodes);
    const filterSet = new Set(filterCenterCodes);
    const scope = new Set<string>();
    const filter = new Set<string>();
    for (const r of rows) {
      // Exclude pending / expired memberships (consistent with every other center
      // surface) — a still-active scholar who rotated off a center must not appear
      // when that center is filtered or scoped.
      if (!isCurrentCenterMembership(r, today)) continue;
      if (scopeSet.has(r.centerCode)) scope.add(r.cwid);
      if (filterSet.has(r.centerCode)) filter.add(r.cwid);
    }
    scopeCenterCwids = [...scope];
    filterCenterCwids = [...filter];
  }

  const filterRosterCwids = await loadSelectedDivisionRosterCwids(client, opts.unitValues ?? []);
  // Loaded on demand: the queue module opens the app's own pool, and this file is
  // reached from ETL entrypoints that must not (tests/unit/etl-disconnect-guard.test.ts).
  const suggestedCwids =
    opts.orcid === "ask"
      ? [
          ...(
            await (await import("@/lib/edit/orcid-queue.server")).loadBestOpenSuggestions(client)
          ).keys(),
        ]
      : [];
  return buildWhere(
    opts,
    scopeCenterCwids,
    filterCenterCwids,
    scopeRosterCwids,
    filterRosterCwids,
    suggestedCwids,
  );
}

/**
 * The cwids of every scholar in `scope` — the people the Profiles roster lists
 * for that viewer with no filter applied (same `where`: department / division
 * codes, division rosters, current center members, institution codes). An
 * `all` scope has no member list: `null`, never "everyone" as an array.
 */
export async function loadScopeMemberCwids(
  scope: DataQualityScope,
  client: DataQualityClient,
): Promise<string[] | null> {
  if (scope.all) return null;
  const rows = await client.scholar.findMany({
    where: await resolveCandidateWhere({ scope }, client),
    select: { cwid: true },
  });
  return rows.map((r) => r.cwid);
}

/** Pending High-tier COI review: `pendingCoiHigh > 0` as a relation filter. */
const WITH_COI_WHERE: Prisma.ScholarWhereInput = {
  coiGapCandidates: { some: { status: "new", tier: "High" } },
};

/** The `field_override` rows that replace a scholar's overview. */
const OVERVIEW_OVERRIDE_WHERE = { entityType: "scholar", fieldName: "overview" } as const;

/** Map override rows to the cwid → text of the NON-blank ones (an override
 *  that is whitespace-only does not count as an overview). */
function overviewOverrides(
  rows: ReadonlyArray<{ entityId: string; value: string | null }>,
): Map<string, string> {
  return new Map(
    rows.filter((r) => nonEmpty(r.value)).map((r) => [r.entityId, r.value as string] as const),
  );
}

/**
 * Every character `String.prototype.trim` strips (ECMAScript WhiteSpace +
 * LineTerminator). A string is blank to `nonEmpty` exactly when it is "" or
 * made only of these, so a blank non-empty overview starts AND ends with one.
 */
export const JS_TRIM_WHITESPACE = [
  "\t", "\n", "\v", "\f", "\r", " ", " ", " ",
  " ", " ", " ", " ", " ", " ", " ", " ",
  " ", " ", " ", " ", " ", " ", " ", "　", "﻿",
] as const;

/**
 * A superset of the scholars whose `overview` column is blank-but-not-NULL to
 * `nonEmpty` ("" or whitespace-only). SQL has no `trim()` filter in Prisma, so
 * the DB path reads these few candidates and applies `nonEmpty` in-app; over-
 * matching (a collation treating some character as ignorable) costs a few extra
 * rows, never a wrong answer.
 */
const BLANK_OVERVIEW_CANDIDATE_WHERE: Prisma.ScholarWhereInput = {
  OR: [
    { overview: "" },
    {
      AND: [
        { OR: JS_TRIM_WHITESPACE.map((c) => ({ overview: { startsWith: c } })) },
        { OR: JS_TRIM_WHITESPACE.map((c) => ({ overview: { endsWith: c } })) },
      ],
    },
  ],
};

/** Overview presence / freshness as `where` fragments — the DB twin of
 *  `hasOverview` + `classifyOverview`, built from the override cwids and the
 *  in-scope cwids whose own overview is blank. */
function overviewWhere(overrideCwids: string[], blankCwids: string[], now: number) {
  const hasText: Prisma.ScholarWhereInput =
    blankCwids.length > 0
      ? { AND: [{ overview: { not: null } }, { cwid: { notIn: blankCwids } }] }
      : { overview: { not: null } };
  const noText: Prisma.ScholarWhereInput =
    blankCwids.length > 0
      ? { OR: [{ overview: null }, { cwid: { in: blankCwids } }] }
      : { overview: null };
  const has: Prisma.ScholarWhereInput =
    overrideCwids.length > 0 ? { OR: [hasText, { cwid: { in: overrideCwids } }] } : hasText;
  const none: Prisma.ScholarWhereInput =
    overrideCwids.length > 0 ? { AND: [noText, { cwid: { notIn: overrideCwids } }] } : noText;
  // `classifyOverview`: age < 1y ⇔ updatedAt > now − 1y (integer ms, exact).
  const oneYearAgo = new Date(now - MS_PER_YEAR);
  const twoYearsAgo = new Date(now - 2 * MS_PER_YEAR);
  const age: Record<OverviewState, Prisma.ScholarWhereInput> = {
    never: none,
    imported: { AND: [has, { overviewProvenance: { is: null } }] },
    lt1yr: { AND: [has, { overviewProvenance: { is: { updatedAt: { gt: oneYearAgo } } } }] },
    "1to2yr": {
      AND: [
        has,
        { overviewProvenance: { is: { updatedAt: { lte: oneYearAgo, gt: twoYearsAgo } } } },
      ],
    },
    gt2yr: { AND: [has, { overviewProvenance: { is: { updatedAt: { lte: twoYearsAgo } } } }] },
  };
  return { none, age };
}

/** The per-row derived fields the two paths compute differently. */
type EntryDerived = {
  chairLabel: string | null;
  isChief: boolean;
  leadershipLabel: string | null;
  leadershipTier: number;
  prominence: number;
  hasOverview: boolean;
  overviewProvenanceAt: Date | undefined;
  coiHigh: number;
  coiMedium: number;
};

type EntryRow = {
  cwid: string;
  slug: string;
  preferredName: string;
  primaryTitle: string | null;
  roleCategory: string | null;
  status: string;
  hasHeadshot: boolean | null;
  headshotCheckedAt: Date | null;
  orcid?: string | null;
  orcidConfirmedAt?: Date | null;
  collegeCode?: string | null;
  department: { name: string } | null;
  division: { name: string } | null;
};

function toEntry(s: EntryRow, d: EntryDerived, now: number): DataQualityEntry {
  const headshot: HeadshotState =
    s.hasHeadshot === true ? "present" : s.hasHeadshot === false ? "missing" : "unknown";
  const { overviewState, overviewUpdatedAt } = classifyOverview(
    d.hasOverview,
    d.overviewProvenanceAt,
    now,
  );
  return {
    cwid: s.cwid,
    slug: s.slug,
    name: s.preferredName,
    title: s.primaryTitle ?? null,
    unit: s.department?.name ?? s.division?.name ?? null,
    roleCategory: s.roleCategory ?? null,
    isChair: d.chairLabel !== null,
    isChief: d.isChief,
    leadership: d.leadershipLabel,
    leadershipTier: d.leadershipTier,
    isVisible: s.status === "active",
    headshot,
    headshotCheckedAt: s.headshotCheckedAt?.toISOString() ?? null,
    hasOverview: d.hasOverview,
    overviewUpdatedAt,
    overviewState,
    pendingCoiHigh: d.coiHigh,
    pendingCoiMedium: d.coiMedium,
    prominence: d.prominence,
    orcid: s.orcid ?? null,
    orcidConfirmed: Boolean(s.orcid) && s.orcidConfirmedAt != null,
    collegeCode: s.collegeCode ?? null,
    editHref: `/edit/scholar/${encodeURIComponent(s.cwid)}`,
  };
}

/** "Chair" for clinical/mixed/basic departments, "Director" for administrative
 *  ones (#58 / #2542). A cwid leading more than one department (unusual) keeps
 *  the LAST row's label; no ordering is defined or needed for that edge case. */
function chairLabels(rows: ReadonlyArray<{ cwid: string; roleKey: string }>): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of rows) {
    out.set(r.cwid, r.roleKey === DEPARTMENT_DIRECTOR_ROLE_KEY ? "Director" : "Chair");
  }
  return out;
}

function coiCounts(rows: ReadonlyArray<{ cwid: string; tier: string; _count: { _all: number } }>) {
  const high = new Map<string, number>();
  const medium = new Map<string, number>();
  for (const r of rows) {
    if (r.tier === "High") high.set(r.cwid, r._count._all);
    else if (r.tier === "Medium") medium.set(r.cwid, r._count._all);
  }
  return { high, medium };
}

const ENTRY_SELECT = {
  cwid: true,
  slug: true,
  preferredName: true,
  primaryTitle: true,
  roleCategory: true,
  status: true,
  overview: true,
  hasHeadshot: true,
  headshotCheckedAt: true,
  orcid: true,
  orcidConfirmedAt: true,
  collegeCode: true,
  department: { select: { name: true } },
  division: { select: { name: true } },
} as const;

/**
 * The DB path (#2596): one page sorted and paged by the stored
 * `rosterLeadershipTier` / `rosterProminence`, with the total and the summary
 * counts as `COUNT`s over the same `where`. Returns `null` (caller falls back to
 * `computeDataQualityEntries`) when any in-scope scholar is unscored.
 *
 * FALLBACK: the stored columns are NULL until `etl:roster-prominence` has run in
 * an environment, and for any scholar created since its last run. Checked with
 * one `LIMIT 1` read over the in-scope set (`hasUnscoredRoster`) before anything
 * else, so a page never regresses before the nightly runs; the in-app path is
 * exactly the pre-#2596 behavior.
 *
 * Staleness, accepted by #2596: the ORDER and the displayed `prominence` /
 * `leadershipTier` are as of the last nightly run (a weight tuned today, or a
 * grant loaded since, moves nothing until the next run). Role facts shown on the
 * row (`isChair`, `isChief`, the leadership label) are read live, as before.
 *
 * Reads: the override rows (whole table, as the in-app path) and the few blank-
 * overview candidates, then COUNTs, then the page's sort keys, then only the
 * page's rows and their chair/chief/center/COI/provenance aggregates.
 */
async function loadRosterFromDb(
  opts: DataQualityOptions,
  client: DataQualityClient,
  where: Prisma.ScholarWhereInput,
  skip: number,
  take: number,
): Promise<{ entries: DataQualityEntry[]; total: number; counts: DataQualityCounts } | null> {
  if (await hasUnscoredRoster(client, where)) return null;

  const now = Date.now();
  const [overrideRows, blankCandidates] = await Promise.all([
    client.fieldOverride.findMany({
      where: OVERVIEW_OVERRIDE_WHERE,
      select: { entityId: true, value: true },
    }),
    client.scholar.findMany({
      where: { AND: [where, BLANK_OVERVIEW_CANDIDATE_WHERE] },
      select: { cwid: true, overview: true },
    }),
  ]);
  const overrideText = overviewOverrides(overrideRows);
  const overview = overviewWhere(
    [...overrideText.keys()],
    blankCandidates.filter((r) => !nonEmpty(r.overview)).map((r) => r.cwid),
    now,
  );

  // The same narrowing `computeDataQualityEntries` applies in-app, as `where`.
  const narrow: Prisma.ScholarWhereInput[] = [];
  if (opts.gap === "no-headshot") narrow.push({ hasHeadshot: false });
  else if (opts.gap === "no-overview") narrow.push(overview.none);
  else if (opts.gap === "has-coi") narrow.push(WITH_COI_WHERE);
  if (opts.overviewAge && opts.overviewAge !== "all") narrow.push(overview.age[opts.overviewAge]);
  const filtered: Prisma.ScholarWhereInput = narrow.length > 0 ? { AND: [where, ...narrow] } : where;
  const countWhere = (extra: Prisma.ScholarWhereInput) =>
    client.scholar.count({ where: { AND: [where, extra] } });

  const [inScope, missingHeadshot, missingOverview, withCoi, filteredTotal, keys] =
    await Promise.all([
      client.scholar.count({ where }),
      countWhere({ hasHeadshot: false }),
      countWhere(overview.none),
      countWhere(WITH_COI_WHERE),
      narrow.length > 0 ? client.scholar.count({ where: filtered }) : Promise.resolve(null),
      loadRosterOrderPage(client, filtered, skip, take),
    ]);
  if (keys === null) return null;
  const counts: DataQualityCounts = { inScope, missingHeadshot, missingOverview, withCoi };
  const total = filteredTotal ?? inScope;
  if (keys.length === 0) return { entries: [], total, counts };

  const cwids = keys.map((k) => k.cwid);
  const [rows, chairRows, chiefRows, centerDirectors, coiRows, provRows] = await Promise.all([
    client.scholar.findMany({ where: { cwid: { in: cwids } }, select: ENTRY_SELECT }),
    client.orgUnitRoleAssignment.findMany({
      where: {
        entityType: "department",
        roleKey: { in: [DEPARTMENT_CHAIR_ROLE_KEY, DEPARTMENT_DIRECTOR_ROLE_KEY] },
        cwid: { in: cwids },
      },
      select: { cwid: true, roleKey: true },
    }),
    client.orgUnitRoleAssignment.findMany({
      where: { entityType: "division", roleKey: DIVISION_CHIEF_ROLE_KEY, cwid: { in: cwids } },
      select: { cwid: true },
    }),
    loadCenterDirectors(client, cwids),
    client.coiGapCandidate.groupBy({
      by: ["cwid", "tier"],
      where: { status: "new", cwid: { in: cwids } },
      _count: { _all: true },
    }),
    client.overviewProvenance.findMany({
      where: { cwid: { in: cwids } },
      select: { cwid: true, updatedAt: true },
    }),
  ]);
  const rowByCwid = new Map(rows.map((r) => [r.cwid, r]));
  const chairLabelByCwid = chairLabels(chairRows);
  const chiefs = new Set(chiefRows.map((r) => r.cwid));
  const coi = coiCounts(coiRows);
  const provByCwid = new Map(provRows.map((r) => [r.cwid, r.updatedAt]));

  const entries: DataQualityEntry[] = [];
  for (const k of keys) {
    const s = rowByCwid.get(k.cwid);
    if (!s) continue; // deleted between the two reads
    const chairLabel = chairLabelByCwid.get(s.cwid) ?? null;
    const isChief = chiefs.has(s.cwid);
    entries.push(
      toEntry(
        s,
        {
          chairLabel,
          isChief,
          leadershipLabel: classifyLeadership(
            s.primaryTitle ?? null,
            chairLabel,
            isChief,
            centerDirectors.has(s.cwid),
            s.department?.name ?? null,
          ).label,
          leadershipTier: k.leadershipTier,
          prominence: k.prominence,
          hasOverview: nonEmpty(s.overview) || overrideText.has(s.cwid),
          overviewProvenanceAt: provByCwid.get(s.cwid),
          coiHigh: coi.high.get(s.cwid) ?? 0,
          coiMedium: coi.medium.get(s.cwid) ?? 0,
        },
        now,
      ),
    );
  }
  return { entries, total, counts };
}

/**
 * The in-app path: compute the FULL, filtered, prominence-sorted entry set +
 * summary counts by loading the whole in-scope roster and scoring it live. Used
 * when the DB path cannot be (see `loadRosterFromDb` on the fallback). Honors
 * everything in `opts` except `limit`/`offset`, which the callers apply.
 */
async function computeDataQualityEntries(
  opts: DataQualityOptions,
  client: DataQualityClient,
  where: Prisma.ScholarWhereInput,
): Promise<{ entries: DataQualityEntry[]; counts: DataQualityCounts }> {
  // Candidate identities + prominence inputs. The whole in-scope set loads (the
  // prominence sort is computed in-app over all of it, then paginated).
  const centerDirectorsRead = loadCenterDirectors(client);
  const [candidates, chairRows, chiefRows, piRows, nihPiRows, coiRows, overrideRows, provRows] =
    await Promise.all([
      client.scholar.findMany({
        where,
        select: { ...ENTRY_SELECT, hIndex: true, scoredPubCount: true },
      }),
      // #2542 contract A — chair/director/chief come from `OrgUnitRoleAssignment`
      // only; `Department.chairCwid` / `Division.chiefCwid` no longer exist as
      // read sources. `roleKey` itself distinguishes Chair vs. Director (#58) —
      // see `chairLabels`.
      client.orgUnitRoleAssignment.findMany({
        where: {
          entityType: "department",
          roleKey: { in: [DEPARTMENT_CHAIR_ROLE_KEY, DEPARTMENT_DIRECTOR_ROLE_KEY] },
        },
        select: { cwid: true, roleKey: true },
      }),
      client.orgUnitRoleAssignment.findMany({
        where: { entityType: "division", roleKey: DIVISION_CHIEF_ROLE_KEY },
        select: { cwid: true },
      }),
      client.grant.groupBy({
        by: ["cwid"],
        // PI prominence weights WCM-administered grants only; exclude RePORTER
        // backfill so a recruit's prior-institution history doesn't inflate it.
        where: { role: { in: [...PI_ROLES] }, source: { not: "RePORTER" } },
        _count: { _all: true },
      }),
      client.grant.groupBy({
        by: ["cwid"],
        where: { role: { in: [...PI_ROLES] }, nihIc: { not: null }, source: { not: "RePORTER" } },
        _count: { _all: true },
      }),
      client.coiGapCandidate.groupBy({
        by: ["cwid", "tier"],
        where: { status: "new" },
        _count: { _all: true },
      }),
      client.fieldOverride.findMany({
        where: OVERVIEW_OVERRIDE_WHERE,
        select: { entityId: true, value: true },
      }),
      // #1077 parity — the last-edited-in-/edit date; absence ⇒ imported VIVO seed.
      client.overviewProvenance.findMany({ select: { cwid: true, updatedAt: true } }),
    ]);

  const chairLabelByCwid = chairLabels(chairRows);
  const chiefs = new Set(chiefRows.map((r) => r.cwid));
  const centerDirectors = await centerDirectorsRead;
  const piCount = new Map(piRows.map((r) => [r.cwid, r._count._all]));
  const nihPiCount = new Map(nihPiRows.map((r) => [r.cwid, r._count._all]));
  const overrideText = overviewOverrides(overrideRows);
  const provByCwid = new Map(provRows.map((r) => [r.cwid, r.updatedAt]));
  const coi = coiCounts(coiRows);

  const now = Date.now();

  let entries: DataQualityEntry[] = candidates.map((s) => {
    const chairLabel = chairLabelByCwid.get(s.cwid) ?? null;
    const isChief = chiefs.has(s.cwid);
    // The formula + tier rules live in `lib/api/prominence.ts` (one definition,
    // shared with the news queue and the nightly writer). The READS stay here:
    // this path scores the whole in-scope roster from grouped aggregates, which
    // is the opposite shape to `computeProminence`'s bounded `IN` reads.
    const { prominence, leadershipTier, leadershipLabel } = scoreProminence({
      scoredPubCount: s.scoredPubCount,
      hIndex: s.hIndex,
      roleCategory: s.roleCategory ?? null,
      primaryTitle: s.primaryTitle ?? null,
      chairLabel,
      isChief,
      isCenterDirector: centerDirectors.has(s.cwid),
      department: s.department?.name ?? null,
      piCount: piCount.get(s.cwid) ?? 0,
      nihPiCount: nihPiCount.get(s.cwid) ?? 0,
    });
    return toEntry(
      s,
      {
        chairLabel,
        isChief,
        leadershipLabel,
        leadershipTier,
        prominence,
        hasOverview: nonEmpty(s.overview) || overrideText.has(s.cwid),
        overviewProvenanceAt: provByCwid.get(s.cwid),
        coiHigh: coi.high.get(s.cwid) ?? 0,
        coiMedium: coi.medium.get(s.cwid) ?? 0,
      },
      now,
    );
  });

  // Summary counts across the in-scope, filtered set (before the gap filter).
  const counts: DataQualityCounts = {
    inScope: entries.length,
    missingHeadshot: entries.filter((e) => e.headshot === "missing").length,
    missingOverview: entries.filter((e) => !e.hasOverview).length,
    withCoi: entries.filter((e) => e.pendingCoiHigh > 0).length,
  };

  // Gap filter — each caller has already sanitized `gap` to the subset that
  // applies to it (module doc comment), so only one of these three branches
  // ever actually narrows the set for a given page.
  if (opts.gap === "no-headshot") entries = entries.filter((e) => e.headshot === "missing");
  else if (opts.gap === "no-overview") entries = entries.filter((e) => !e.hasOverview);
  else if (opts.gap === "has-coi") entries = entries.filter((e) => e.pendingCoiHigh > 0);

  // Overview-age filter (#6) — Profiles-only; the COI page never sets this.
  if (opts.overviewAge && opts.overviewAge !== "all") {
    entries = entries.filter((e) => e.overviewState === opts.overviewAge);
  }

  // Leadership tier first (Dean #1), then prominence desc, then name, then cwid:
  // the one roster order, shared with the DB path (`compareRosterOrder`).
  entries.sort(compareRosterOrder);

  return { entries, counts };
}

/** Load one page of the roster — the prominence-sorted slice + total + counts.
 *  DB-sorted and paged when every in-scope scholar is scored, else the in-app
 *  path (`loadRosterFromDb` documents the fallback). */
export async function loadDataQualityRoster(
  opts: DataQualityOptions,
  client: DataQualityClient,
): Promise<DataQualityResult> {
  const take = Math.min(Math.max(opts.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
  const skip = Math.max(opts.offset ?? 0, 0);
  const where = await resolveCandidateWhere(opts, client);
  const fromDb = await loadRosterFromDb(opts, client, where, skip, take);
  if (fromDb) return fromDb;
  const { entries, counts } = await computeDataQualityEntries(opts, client, where);
  return { entries: entries.slice(skip, skip + take), total: entries.length, counts };
}

/** Upper bound on rows in one CSV export — keeps a steward's "export everything"
 *  bounded; the export route logs when it truncates. */
export const DATA_QUALITY_EXPORT_CAP = 5000;

export type DataQualityExport = {
  /** The top rows (prominence-sorted), capped at DATA_QUALITY_EXPORT_CAP. */
  rows: DataQualityEntry[];
  /** Total matching the filters, before the cap. */
  total: number;
  /** True when `total` exceeded the cap and `rows` was truncated. */
  truncated: boolean;
};

/**
 * The full (capped) filtered + prominence-sorted set for CSV export — same scope
 * and filters as the page, just unpaginated: the DB path's first
 * `DATA_QUALITY_EXPORT_CAP` rows, or the in-app path's when it falls back.
 */
export async function loadDataQualityExport(
  opts: DataQualityOptions,
  client: DataQualityClient,
): Promise<DataQualityExport> {
  const where = await resolveCandidateWhere(opts, client);
  const fromDb = await loadRosterFromDb(opts, client, where, 0, DATA_QUALITY_EXPORT_CAP);
  if (fromDb) {
    return {
      rows: fromDb.entries,
      total: fromDb.total,
      truncated: fromDb.total > DATA_QUALITY_EXPORT_CAP,
    };
  }
  const { entries } = await computeDataQualityEntries(opts, client, where);
  const total = entries.length;
  return {
    rows: entries.slice(0, DATA_QUALITY_EXPORT_CAP),
    total,
    truncated: total > DATA_QUALITY_EXPORT_CAP,
  };
}


const BASE_CSV_HEADERS = ["rank", "cwid", "name", "title", "unit", "person_type", "leadership"] as const;
/** Profiles-only columns (Status + gaps). */
const PROFILE_CSV_HEADERS = [
  "visible",
  "headshot",
  "headshot_checked",
  "has_overview",
  "overview_updated",
  "orcid",
  "orcid_confirmed",
] as const;
/** COI-page-only columns. */
const COI_CSV_HEADERS = ["pending_coi_high", "pending_coi_medium"] as const;
const TAIL_CSV_HEADERS = ["prominence"] as const;

/** The CSV "overview_updated" cell: the edit date (YYYY-MM-DD) when known,
 *  "imported" for the un-edited VIVO seed, "" when there's no overview. */
function overviewUpdatedCell(e: DataQualityEntry): string {
  if (e.overviewUpdatedAt) return e.overviewUpdatedAt.slice(0, 10);
  return e.overviewState === "imported" ? "imported" : "";
}

/** Serialize export rows to a CSV string. `rank` is the 1-based position in the
 *  prominence-sorted set the rows arrive in. `includeProfileCols`/`includeCoi`
 *  must match what the CALLING page's table actually renders — Profiles sets
 *  `{includeProfileCols:true, includeCoi:false}`, the COI page the reverse.
 *  Never `true` for both: each dimension is scoped to its own page (module
 *  doc comment), and the CSV must not carry a column its page never shows. */
export function buildDataQualityCsv(
  rows: readonly DataQualityEntry[],
  opts: { includeProfileCols: boolean; includeCoi: boolean },
): string {
  const headers = [
    ...BASE_CSV_HEADERS,
    ...(opts.includeProfileCols ? PROFILE_CSV_HEADERS : []),
    ...(opts.includeCoi ? COI_CSV_HEADERS : []),
    ...TAIL_CSV_HEADERS,
  ];
  const body = rows.map((e, i) => {
    const base = [
      i + 1,
      e.cwid,
      e.name,
      e.title ?? "",
      e.unit ?? "",
      formatRoleCategory(e.roleCategory) ?? e.roleCategory ?? "",
      e.leadership ?? "",
    ];
    const profile = opts.includeProfileCols
      ? [
          e.isVisible ? "yes" : "no",
          e.headshot,
          e.headshotCheckedAt?.slice(0, 10) ?? "",
          e.hasOverview ? "yes" : "no",
          overviewUpdatedCell(e),
          e.orcid ?? "",
          e.orcid ? (e.orcidConfirmed ? "yes" : "no") : "",
        ]
      : [];
    const coi = opts.includeCoi ? [e.pendingCoiHigh, e.pendingCoiMedium] : [];
    return [...base, ...profile, ...coi, e.prominence.toFixed(2)];
  });
  return toCsv(headers, body);
}

// ---------------------------------------------------------------------------
// Shared param parsing (#3/#4/#5/#6) — the page and the export route parse the
// SAME query string identically through this helper, so they can never drift.
// ---------------------------------------------------------------------------

function parseGap(v: string | undefined): DataQualityGapFilter {
  return v === "no-headshot" || v === "no-overview" || v === "has-coi" ? v : "all";
}

function parseOverviewAge(v: string | undefined): OverviewAgeFilter {
  return v === "imported" || v === "never" || v === "lt1yr" || v === "1to2yr" || v === "gt2yr"
    ? v
    : "all";
}

/** Moved to `lib/edit/person-filter.ts`; re-exported for existing importers. */
export { parseUnitValue };

export type ParsedDataQualityParams = {
  q: string;
  roleCategories: string[];
  units: EditRosterUnitFilter[];
  /** The raw encoded unit values (`dept:CODE` …) — for href building + UI seeding. */
  unitValues: string[];
  gap: DataQualityGapFilter;
  /** Profiles-only; the COI page parses this too (dual-source parser, module
   *  doc comment) but never passes it through to `loadDataQualityRoster`. */
  overviewAge: OverviewAgeFilter;
  includeHidden: boolean;
  /** Profiles roster: `?students=1` includes doctoral students / alumni, which
   *  it hides by default. (The COI page keeps the older `hidden=0` switch.) */
  includeStudents: boolean;
  /** `?students=` was given (`1` or `0`). Absent, the page applies the viewer's
   *  default: students shown for an educational-program admin, else hidden. */
  studentsExplicit: boolean;
  /** Profiles roster: `?visibility=hidden` lists only suppressed profiles. */
  hiddenOnly: boolean;
  /** Profiles roster: `?visibility=visible` leaves suppressed profiles out. */
  visibleOnly: boolean;
  /** Profiles roster: `?orcid=missing|ask|unconfirmed`; anything else = no filter. */
  orcid?: OrcidFilter;
  /** Profiles roster: `?nih=`, the funding filter. */
  funding: FundingFilter;
  ranks: RankFilter[];
  page: number;
};

/**
 * Parse the roster's filter/pagination query params from EITHER a Web
 * `URLSearchParams` (the export route) OR a Next.js searchParams object (the
 * page) — the dual-source idiom from `lib/api/search-flags.ts`. Multi-value
 * params (`type`, `unit`) arrive as repeated keys.
 */
export function parseDataQualityParams(
  source: URLSearchParams | Record<string, string | string[] | undefined>,
): ParsedDataQualityParams {
  const valuesOf = (key: string): string[] => {
    if (source instanceof URLSearchParams) return source.getAll(key);
    const raw = source[key];
    return Array.isArray(raw) ? raw : raw !== undefined ? [raw] : [];
  };
  const first = (key: string): string | undefined => valuesOf(key)[0];

  const q = (first("q") ?? "").trim();
  const person = parsePersonFilter(source);
  const { types: roleCategories } = person;
  // An old Profiles link's `?college=CODE` is the unit `college:CODE`.
  const code = first("college") ?? "";
  const legacy = /^[A-Za-z0-9]{1,16}$/.test(code) ? `college:${code}` : null;
  const unitValues =
    legacy && !person.unitValues.includes(legacy)
      ? [...person.unitValues, legacy]
      : person.unitValues;
  const units = unitValues === person.unitValues ? person.units : decodeUnitValues(unitValues);
  const hidden = first("hidden");

  return {
    q,
    roleCategories,
    units,
    unitValues,
    gap: parseGap(first("gap")),
    overviewAge: parseOverviewAge(first("overviewAge")),
    includeHidden: !(hidden === "0" || hidden === "false"),
    includeStudents: first("students") === "1",
    studentsExplicit: first("students") === "1" || first("students") === "0",
    hiddenOnly: first("visibility") === "hidden",
    visibleOnly: first("visibility") === "visible",
    orcid: ORCID_FILTERS.find((o) => o === first("orcid")),
    funding: parseFunding(first(FUNDING_PARAM)),
    ranks: RANK_FILTERS.filter((r) => valuesOf("rank").includes(r)),
    page: Math.max(Number.parseInt(first("page") ?? "0", 10) || 0, 0),
  };
}

// ---------------------------------------------------------------------------
// Filter-bar facet options (#4/#5) — person types + the org-unit hierarchy
// (departments with their child divisions + a flat centers group), each with a
// static active-scholar count for the RosterFacet UI.
// ---------------------------------------------------------------------------

/** One selectable facet value with a count, matching the RosterFacet shape. */
export type DataQualityFacetOption = { value: string; label: string; count: number };

export type DataQualityFacets = {
  /** Person types present on active scholars, with counts. */
  roleCategories: DataQualityFacetOption[];
  /** Departments (value `dept:CODE`) each with their child divisions (`div:CODE`). */
  departments: Array<DataQualityFacetOption & { divisions: DataQualityFacetOption[] }>;
  /** Research centers (value `center:CODE`), with active-member counts. */
  centers: DataQualityFacetOption[];
  /** ED primary organizations present on active scholars (value `inst:CODE`,
   *  label `institutionDisplayName`). No null bucket: a scholar with no
   *  `primaryOrgCode` (pre-backfill rows) is simply not selectable here. */
  institutions: DataQualityFacetOption[];
  /** Cornell colleges on Cornell Ithaca rows (value `college:CODE`, label
   *  `cornellCollegeName`; Dyson and the Hotel School under SC Johnson), largest
   *  first, then `college:OTHER` (offices) and `college:NONE`. A page offers these only where it
   *  admits those rows (`asksForIthaca`). */
  colleges?: DataQualityFacetOption[];
  /** Rank (value = `RankFilter`), highest first, zero-count ranks dropped. */
  ranks?: DataQualityFacetOption[];
};

const ACTIVE_WHERE = { deletedAt: null, status: "active" } as const;

/** AND the non-empty clauses; one clause comes back as itself, so an
 *  unfiltered facet query is the same `where` it always was. */
function allOf(...ws: Prisma.ScholarWhereInput[]): Prisma.ScholarWhereInput {
  const xs = ws.filter((w) => Object.keys(w).length > 0);
  return xs.length === 0 ? {} : xs.length === 1 ? xs[0] : { AND: xs };
}

const byCountDesc = (a: DataQualityFacetOption, b: DataQualityFacetOption) =>
  b.count - a.count || a.label.localeCompare(b.label);


/**
 * Load the filter-bar facets. The option set is the full catalog, matching v1's
 * global dropdowns; the query (not the option list) remains the scope boundary.
 *
 * Counts are disjunctive when `selection` is passed (Paul, 12-15: Anesthesiology
 * must not show 2,506 full-time faculty): each facet group is counted with the
 * OTHER groups' selections applied, never its own, so its options stay pickable.
 * The groups: person type; units (dept / division / center, one OR'd group,
 * `lib/edit/person-filter.ts`); and institutions, AND'd with the units, from
 * `inst:` in `unit` or a report's separate `insts` (26 / 27). Rank counts
 * honor every group. No `selection` = static counts.
 *
 * Dept / division / role counts are active scholars (`ACTIVE_WHERE`). Center
 * counts are date-active MEMBERSHIPS (pending / expired excluded, matching the
 * center filter); note a center count can still slightly exceed the filtered row
 * count because a membership cannot be joined to the scholar's active status in a
 * `groupBy` — a few may point at since-inactivated scholars.
 */
export async function loadDataQualityFacets(
  client: DataQualityClient,
  /** Also offer Cornell Ithaca person types (`ithaca_*`). Ithaca rows are
   *  `status = 'external'`, so ACTIVE_WHERE never counts them; only the ORCID pages,
   *  which list Ithaca scholars, opt in. Every other facet stays WCM-only. */
  opts: {
    ithacaRoles?: boolean;
    /** Count instructor / lecturer under full-time faculty (`foldRankType`). */
    foldRankTypes?: boolean;
    /** The page's current person selection: raw `type` values (already
     *  defaulted, `any` = none) and raw `unit` values. */
    selection?: {
      types?: readonly string[];
      unitValues?: readonly string[];
      /** Bare institution codes of a SEPARATE `inst` param (reports 26 / 27),
       *  AND'd with `unitValues`, the same as an `inst:` value in `unit`. */
      insts?: readonly string[];
      /** The Profiles roster's Rank facet (AND'd). */
      ranks?: readonly RankFilter[];
      /** The viewer's scope: every count stays inside it. */
      scope?: DataQualityScope;
    };
  } = {},
): Promise<DataQualityFacets> {
  // Same UTC calendar day as the filter (isCurrentCenterMembership), so option counts match results.
  const today = new Date(utcToday());
  const picked = (opts.selection?.types ?? []).filter((t) => t !== "any");
  const types =
    opts.foldRankTypes && picked.includes("full_time_faculty")
      ? [...picked, ...RANK_SUBSUMED_TYPES]
      : picked;
  // Institutions are their own AND'd group (`personFilterWhere`), whether they
  // ride `unit` as `inst:` or a report's separate `insts`.
  const rawUnits = opts.selection?.unitValues ?? [];
  const unitValues = rawUnits.filter((u) => parseUnitValue(u)?.kind !== "institution");
  const insts = [
    ...new Set([
      ...(opts.selection?.insts ?? []),
      ...unitCodes(decodeUnitValues(rawUnits), "institution"),
    ]),
  ];
  // Through the shared rule (`personFilterWhere`), never a hand-written who-filter.
  const typeRule = personFilterWhere({ types, unitValues: [] }, []).roleCategory;
  const byType: Prisma.ScholarWhereInput = typeRule ? { roleCategory: typeRule } : {};
  // The shared unit rule (centers → current members, divisions + their rosters,
  // undecodable values match nothing), via the roster's own where builder.
  const byUnit: Prisma.ScholarWhereInput =
    unitValues.length > 0 ? await resolveCandidateWhere({ scope: { all: true }, unitValues }, client) : {};
  const selRanks = [...(opts.selection?.ranks ?? [])];
  const byRank: Prisma.ScholarWhereInput =
    selRanks.length > 0 ? { OR: selRanks.map((r) => RANK_WHERE[r]) } : {};
  const scope = opts.selection?.scope;
  const byScope: Prisma.ScholarWhereInput =
    scope && !scope.all ? await resolveCandidateWhere({ scope }, client) : {};
  const byInst: Prisma.ScholarWhereInput =
    personFilterWhere({ types: [], unitValues: insts.map((c) => `inst:${c}`) }, []).unit ?? {};
  // A unit (dept / division / center) count honors the institutions, and an
  // institution count honors the units: two facets, each ignoring only itself.
  const forUnits = allOf(byType, byInst, byRank, byScope);
  const forInsts = allOf(byType, byUnit, byRank, byScope);
  // A center count is a membership count with no scholar relation to filter on,
  // so the other groups narrow it by the matching people's CWIDs.
  const WITH_ITHACA: Prisma.ScholarWhereInput = {
    deletedAt: null,
    OR: [{ status: "active" }, { campus: "ithaca", status: "external" }],
  };
  const roleBase = opts.ithacaRoles ? WITH_ITHACA : ACTIVE_WHERE;
  const memberCwids =
    types.length > 0 || insts.length > 0 || selRanks.length > 0 || (scope && !scope.all)
      ? (await client.scholar.findMany({ where: allOf(ACTIVE_WHERE, forUnits), select: { cwid: true } })).map(
          (r) => r.cwid,
        )
      : null;
  const [deptRows, divRows, ctrRows, roleAgg, deptAgg, divAgg, instAgg, collegeAgg, ctrAgg] =
    await Promise.all([
      client.department.findMany({ select: { code: true, name: true }, orderBy: { name: "asc" } }),
      client.division.findMany({
        select: { code: true, name: true, deptCode: true },
        orderBy: { name: "asc" },
      }),
      client.center.findMany({ select: { code: true, name: true }, orderBy: { name: "asc" } }),
      client.scholar.groupBy({
        by: ["roleCategory"],
        where: allOf(
          roleBase,
          byUnit,
          byInst,
          byRank,
          byScope,
        ),
        _count: { _all: true },
      }),
      client.scholar.groupBy({ by: ["deptCode"], where: allOf(ACTIVE_WHERE, forUnits), _count: { _all: true } }),
      client.scholar.groupBy({ by: ["divCode"], where: allOf(ACTIVE_WHERE, forUnits), _count: { _all: true } }),
      // Cornell Ithaca rows are `external`, never `active`; they count toward
      // their institution (Cornell University), which is how the roster lists them.
      client.scholar.groupBy({
        by: ["primaryOrgCode"],
        where: allOf(WITH_ITHACA, forInsts),
        _count: { _all: true },
      }),
      client.scholar.groupBy({
        by: ["collegeCode"],
        where: { deletedAt: null, campus: "ithaca", status: "external" },
        _count: { _all: true },
      }),
      client.centerMembership.groupBy({
        by: ["centerCode"],
        where: {
          AND: [
            { OR: [{ startDate: null }, { startDate: { lte: today } }] },
            { OR: [{ endDate: null }, { endDate: { gte: today } }] },
            // Invitees are not current members. Explicit null arm: Prisma
            // `not` never matches a NULL row in MySQL.
            { OR: [{ membershipRoleKey: null }, { membershipRoleKey: { not: INVITED_ROLE_KEY } }] },
            ...(memberCwids ? [{ cwid: { in: memberCwids } }] : []),
          ],
        },
        _count: { _all: true },
      }),
    ]);

  // A selection narrows the counts, never the option list: a type or
  // institution with no one under the other filters still shows, at 0
  // (Doctoral student under Anesthesiology, 12-15).
  const narrowsRoles = Object.keys(allOf(byUnit, byInst, byRank, byScope)).length > 0;
  const narrowsInsts = Object.keys(forInsts).length > 0;
  const [roleList, instList] = await Promise.all([
    narrowsRoles
      ? client.scholar.groupBy({ by: ["roleCategory"], where: roleBase, _count: { _all: true } })
      : roleAgg,
    narrowsInsts
      ? client.scholar.groupBy({ by: ["primaryOrgCode"], where: WITH_ITHACA, _count: { _all: true } })
      : instAgg,
  ]);
  const instCount = new Map(instAgg.map((r) => [r.primaryOrgCode ?? "", r._count._all] as const));

  const roleCount = new Map<string, number>();
  for (const r of roleAgg) {
    const k = (opts.foldRankTypes ? foldRankType(r.roleCategory) : r.roleCategory) ?? "";
    roleCount.set(k, (roleCount.get(k) ?? 0) + r._count._all);
  }
  const deptCount = new Map(deptAgg.map((r) => [r.deptCode ?? "", r._count._all] as const));
  const divCount = new Map(divAgg.map((r) => [r.divCode ?? "", r._count._all] as const));
  const ctrCount = new Map(ctrAgg.map((r) => [r.centerCode, r._count._all] as const));

  const roleCategories: DataQualityFacetOption[] = roleList
    .map((r) => r.roleCategory)
    .filter((v): v is string => Boolean(v))
    // The `instructor` / `lecturer` person types hold only the handful whose sole
    // faculty flag is that leaf (7 in prod vs ~900 Instructor-titled scholars, most
    // typed full-time or affiliated). The Rank facet finds them all; offering the
    // tiny bucket here reads as "we only have 7 instructors".
    .filter((v) => !(RANK_SUBSUMED_TYPES as readonly string[]).includes(v))
    .map((value) => ({
      value,
      label: formatRoleCategory(value) ?? value,
      count: roleCount.get(value) ?? 0,
    }))
    .sort(byCareerStage);

  // Show each division's parent department in its label, so every division is
  // self-identifying — division names are unique only within a department (both
  // Medicine and Pediatrics have a "Cardiology"), and under search the parent dept
  // row may be filtered out, leaving the indent meaningless.
  const deptNameByCode = new Map(deptRows.map((d) => [d.code, d.name] as const));

  const divByDept = new Map<string, DataQualityFacetOption[]>();
  for (const d of divRows) {
    const parent = deptNameByCode.get(d.deptCode);
    const label = parent ? `${d.name} (${parent})` : d.name;
    const arr = divByDept.get(d.deptCode) ?? [];
    arr.push({ value: `div:${d.code}`, label, count: divCount.get(d.code) ?? 0 });
    divByDept.set(d.deptCode, arr);
  }

  // Units and institutions list largest-first; a unit click never reshuffles
  // them (their counts ignore the unit selection), a type click can. The
  // facet's search box covers finding one by name.
  const departments = deptRows
    .map((dep) => ({
      value: `dept:${dep.code}`,
      label: dep.name,
      count: deptCount.get(dep.code) ?? 0,
      divisions: (divByDept.get(dep.code) ?? []).sort(byCountDesc),
    }))
    .sort(byCountDesc);

  const centers: DataQualityFacetOption[] = ctrRows
    .map((c) => ({
      value: `center:${c.code}`,
      label: c.name,
      count: ctrCount.get(c.code) ?? 0,
    }))
    .sort(byCountDesc);

  const institutions: DataQualityFacetOption[] = instList
    .flatMap((r) =>
      r.primaryOrgCode
        ? [
            {
              value: `inst:${r.primaryOrgCode}`,
              label: institutionDisplayName(r.primaryOrgCode),
              count: instCount.get(r.primaryOrgCode) ?? 0,
            },
          ]
        : [],
    )
    .sort(byCountDesc);

  const rankCounts = await Promise.all(
    RANK_FILTERS.map((r) =>
      client.scholar.count({ where: allOf({ ...ACTIVE_WHERE, ...RANK_WHERE[r] }, byType, byUnit, byInst, byScope) }),
    ),
  );
  // A rank nobody holds stays hidden; one that only the other filters empty shows at 0.
  const narrowsRanks = Object.keys(allOf(byType, byUnit, byInst, byScope)).length > 0;
  const rankExists = narrowsRanks
    ? await Promise.all(RANK_FILTERS.map((r) => client.scholar.count({ where: { ...ACTIVE_WHERE, ...RANK_WHERE[r] } })))
    : rankCounts;
  const ranks = RANK_FILTERS.map((value, i) => ({
    value,
    label: RANK_LABELS[value],
    count: rankCounts[i],
  })).filter((r, i) => rankExists[i] > 0 || selRanks.includes(r.value));

  // Colleges (Dyson and the Hotel School under SC Johnson), then the offices together
  // (library, research division), then the people with none.
  const collegeCounts = new Map<string, number>();
  for (const r of collegeAgg) {
    const code = r.collegeCode === null ? NO_COLLEGE : foldCollege(r.collegeCode);
    collegeCounts.set(code, (collegeCounts.get(code) ?? 0) + r._count._all);
  }
  const colleges: DataQualityFacetOption[] = [...collegeCounts]
    .filter(([code]) => code !== NO_COLLEGE && code !== OTHER_CORNELL_UNITS)
    .map(([code, count]) => ({ value: `college:${code}`, label: cornellCollegeName(code), count }))
    .sort(byCountDesc);
  const other = collegeCounts.get(OTHER_CORNELL_UNITS);
  if (other)
    colleges.push({ value: `college:${OTHER_CORNELL_UNITS}`, label: OTHER_CORNELL_UNITS_LABEL, count: other });
  const none = collegeCounts.get(NO_COLLEGE);
  if (none) colleges.push({ value: `college:${NO_COLLEGE}`, label: NO_COLLEGE_LABEL, count: none });

  return { roleCategories, departments, centers, institutions, colleges, ranks };
}
