/**
 * Centers data layer — `/centers/[slug]` page.
 *
 * `Center` is metadata; `CenterMembership` is the join to scholars.
 * Membership is hand-loaded from `data/center-members/<slug>.txt` until
 * upstream systems land. Member rows are shaped into `DepartmentFacultyHit`
 * so the existing `PersonRow` and `RoleChipRow` components render them
 * unchanged.
 */
import { cache } from "react";
import { prisma } from "@/lib/db";
import { Prisma, type ExternalMember } from "@/lib/generated/prisma/client";
import { isCornellDirectoryMembersEnabled } from "@/lib/edit/cornell-directory-flag";
import {
  countActiveCenterMembersByCode,
  isCenterMembershipActive,
  todayIso,
} from "@/lib/api/center-member-count";
import { cachedRead } from "@/lib/api/swr-cache";
import { attachTopMesh, loadTopMeshForMembers, withTopMesh } from "@/lib/api/roster-mesh";

// Re-exported for the many call sites that already import them from here.
export {
  countActiveCenterMembersByCode,
  isCenterMembershipActive,
  type CenterMemberCountClient,
} from "@/lib/api/center-member-count";
import { headshotUrl, identityImageEndpoint } from "@/lib/headshot";
import { EXTERNAL_LEADERS } from "@/lib/external-leaders";
import { formatRoleCategory } from "@/lib/role-display";
import { groupToRawValues, type RoleGroupLabel } from "@/lib/role-groups";
import { isPublicLeader, isPubliclyDisplayed, publicRoleWhere } from "@/lib/eligibility";
import { extractLastNameSort } from "@/lib/name-sort";
import {
  matchesRosterQuery,
  normalizeRosterQuery,
  rankRoster,
  type RankableRosterEntry,
  type RosterSort,
} from "@/lib/roster-sort";
import { loadRosterCounts } from "@/lib/api/roster-counts";
import {
  CENTER_ENTITY_TYPE,
  CENTER_PROGRAM_ENTITY_TYPE,
  MEMBER_ROLE_KEY,
  deriveMembershipType,
  formatLeadershipTitle,
} from "@/lib/org-unit-roles";
import type {
  DepartmentFacultyHit,
  DepartmentTopicArea,
} from "@/lib/api/departments";
import type { AuthorChip } from "@/components/publication/author-chip-row";
import type { DeptPublicationCard } from "@/lib/api/dept-highlights";
import type {
  PubSort,
  PubListOpts,
  DeptListPubResult,
  GrantSort,
  DeptListGrantResult,
} from "@/lib/api/dept-lists";
import {
  buildUnitGrantCards,
  loadUnitGrantProjects,
} from "@/lib/api/unit-grant-projects";
import { unitPublicationWhere } from "@/lib/api/unit-publication-where";
import {
  isAuthorHidden,
  isUnitSuppressed,
  loadAllPublicationSuppressions,
  resolveUnitDarkPmids,
} from "@/lib/api/manual-layer";
import {
  loadPublicFamiliesForMembers,
  ROSTER_ROW_METHODS_CAP,
  type MemberMethodFamily,
} from "@/lib/api/methods-roster";
import { isCenterMethodsFacetEnabled } from "@/lib/profile/methods-lens-flags";
import { isCenterDiseaseFacetEnabled } from "@/lib/center-disease-flags";
import {
  buildPublishedDiseasesByCwid,
  type CenterMemberDisease,
} from "@/lib/center-member-diseases";
import { fetchDirectoryPeopleByCwid, type DirectoryPerson } from "@/lib/sources/ldap";
import {
  CORNELL_EXTERNAL_SOURCE,
  enabledExternalMemberSources,
} from "@/lib/edit/external-member-sources";
import {
  buildExternalMemberHit,
  loadExternalMembersByCuid,
} from "@/lib/api/external-members";
import { resolveSearchPubsTranslationalStageFacet } from "@/lib/api/search-flags";
import { displayStage } from "@/lib/translational-stage";

/**
 * Active CWID set for a center's public surfaces. Reads the membership rows,
 * keeps only those active per § 3.3 (a center's roster is small, so the
 * date filter is an in-memory scan), then filters the survivors through
 * `Scholar` (non-deleted + `status='active'`) so a dormant or soft-deleted
 * scholar never surfaces — edge 10, and the same `Scholar` gate Phase 8's
 * `loadDivisionMemberCwids` applies. Every public center read funnels through
 * this so the page, stats, highlights, topics, publications, grants and
 * spotlight all agree on who counts.
 *
 * DO NOT apply the #536 / #2202 role carve here — same reasoning as
 * `loadDivisionMemberCwids`. This feeds the center's publications, grants,
 * topics and spotlight, and #718 retains a hidden scholar's publications. The
 * carve is applied by the PEOPLE-facing callers: the `scholarCount` hero stat in
 * `getCenterUncached` and the roster query in `getCenterMembersUncached`.
 */
export const loadActiveCenterMemberCwids = cache(async (
  centerCode: string,
): Promise<string[]> => {
  const today = todayIso();
  const rows = (await prisma.centerMembership.findMany({
    where: { centerCode },
    select: { cwid: true, startDate: true, endDate: true, membershipRoleKey: true },
  })) as Array<{ cwid: string; startDate: Date | null; endDate: Date | null; membershipRoleKey: string | null }>;
  const activeCwids = rows
    .filter((r) => isCenterMembershipActive(r, today))
    .map((r) => r.cwid);
  if (activeCwids.length === 0) return [];
  const scholars = await prisma.scholar.findMany({
    where: { cwid: { in: activeCwids }, deletedAt: null, status: "active" },
    select: { cwid: true },
  });
  return scholars.map((s) => s.cwid);
});


/**
 * #1137 — does this center define a program taxonomy (≥1 `CenterProgram` row)?
 * Drives the data-driven gate for the Collaboration tab (today only the Meyer
 * Cancer Center qualifies), so "just the Cancer Center for now" needs no
 * hardcoded center code. A cheap count — no row hydration.
 */
export async function centerHasPrograms(centerCode: string): Promise<boolean> {
  const n = await prisma.centerProgram.count({ where: { centerCode } });
  return n > 0;
}

/**
 * #1103 — one ACTIVE center membership of a single scholar, for the reverse
 * "Centers" card on the profile (the inverse of the center-page roster). The
 * card links `name` → `/centers/<slug>`. `programLabel` / `membershipType` are
 * populated only when the membership row carries them (all legacy rows are
 * null) — the card omits them silently otherwise.
 */
export type ScholarCenterAffiliation = {
  code: string;
  slug: string;
  /** Curated official name, falling back to `Center.name` (resolver contract,
   *  symmetric with org-unit-names). */
  name: string;
  programLabel: string | null;
  membershipType: CenterMembershipType | null;
};

/**
 * Reverse query for #1103: the ACTIVE center memberships of one scholar, for
 * the profile "Centers" card. Mirrors the public roster's gating exactly — only
 * rows active per § 3.3 (`isCenterMembershipActive`) survive, so a pending or
 * lapsed membership NEVER shows. A retired (whole-unit-suppressed) center is
 * dropped too, matching `getCenter`'s 404. Ordered by `Center.sortOrder` then
 * name, the same order the centers directory uses.
 *
 * PRISMA-SOURCED ONLY — this adds no search-index/browse-facet key (#1074/#1076).
 */
export async function getScholarCenterAffiliations(
  cwid: string,
): Promise<ScholarCenterAffiliation[]> {
  const today = todayIso();
  const memberships = (await prisma.centerMembership.findMany({
    where: { cwid },
    select: {
      centerCode: true,
      membershipType: true,
      membershipRoleKey: true,
      startDate: true,
      endDate: true,
      center: {
        select: {
          code: true,
          slug: true,
          name: true,
          officialName: true,
          sortOrder: true,
        },
      },
      program: { select: { label: true } },
    },
  })) as Array<{
    centerCode: string;
    membershipType: CenterMembershipType | null;
    startDate: Date | null;
    endDate: Date | null;
    membershipRoleKey: string | null;
    center: {
      code: string;
      slug: string;
      name: string;
      officialName: string | null;
      sortOrder: number;
    } | null;
    program: { label: string } | null;
  }>;

  // §3.3 active filter — non-negotiable. Drop pending/lapsed and any orphaned
  // row whose center join is missing.
  const active = memberships.filter(
    (m) =>
      m.center !== null &&
      isCenterMembershipActive(m, today),
  );
  if (active.length === 0) return [];

  // #540 — drop retired (whole-unit-suppressed) centers, mirroring getCenter's
  // 404 so the card never links to a 404 page.
  const codes = Array.from(new Set(active.map((m) => m.centerCode)));
  const suppressedFlags = await Promise.all(
    codes.map(async (code) => [code, await isUnitSuppressed("center", code, prisma)] as const),
  );
  const suppressed = new Set(
    suppressedFlags.filter(([, isHidden]) => isHidden).map(([code]) => code),
  );

  return active
    .filter((m) => !suppressed.has(m.centerCode))
    .map((m) => ({
      code: m.center!.code,
      slug: m.center!.slug,
      name: m.center!.officialName ?? m.center!.name,
      programLabel: m.program?.label ?? null,
      membershipType: m.membershipType,
      sortOrder: m.center!.sortOrder,
    }))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
    .map(({ sortOrder: _sortOrder, ...rest }) => rest);
}

/** One holder of one leadership entry on a center (#2542 Phase B). */
export type CenterLeader = {
  cwid: string;
  preferredName: string;
  primaryTitle: string | null;
  /** Null for a leader with no Scholar row (e.g. an executive director on
   *  staff): named from ED, rendered without a profile link. */
  slug: string | null;
  identityImageEndpoint: string;
  /** Set for a Cornell (Ithaca) leader; absent for WCM. */
  institution?: string;
  /** The vocabulary entry's display label — `OrgUnitRole.label` — e.g.
   *  "Director", "Co-Director", "Associate Director". The noun `center-page.tsx`
   *  renders via `formatLeadershipTitle`; never hardcoded. */
  roleLabel: string;
  /** Interim/acting qualifier — `OrgUnitRoleAssignment.interim` (#2542).
   *  #540 / ADR-005 Amendment 1 § A1.1. */
  isInterim: boolean;
};

export type CenterDetail = {
  code: string;
  name: string;
  slug: string;
  description: string | null;
  /** #1021 — curated outbound website URL, or null. Rendered beside the name. */
  url: string | null;
  /**
   * #2542 Phase B — the center's leadership group: every `leadership`-group,
   * `profileTitle`-eligible role holder (director, co-directors, associate
   * directors, …), ordered by the vocabulary's `sortOrder` then the
   * assignment's own `sortOrder` then `cwid` as a stable tiebreak. `[]` for a
   * center with no curated leadership.
   */
  leadership: CenterLeader[];
  scholarCount: number;
  /** True when `scholarCount` includes external members with no profile (CTSC
   *  feed / Cornell), so the page labels the count "members", not "scholars". */
  hasExternalMembers: boolean;
};

/** Research vs clinical membership flavor (#552). Null on legacy/unclassified
 *  rows and on members of centers without a program taxonomy. */
export type CenterMembershipType = "research" | "clinical";

/**
 * @deprecated #962 alias — the type was hoisted to `lib/api/methods-roster` as
 * `MemberMethodFamily` (#974, now shared with the dept/division rosters). Kept as
 * a re-export so existing `@/lib/api/centers` importers keep resolving.
 */
export type CenterMemberFamily = MemberMethodFamily;

/** A center member — a department faculty hit plus the center-specific
 *  classification (#552) the facet sidebar + per-row badge consume. */
export type CenterMemberHit = DepartmentFacultyHit & {
  membershipType: CenterMembershipType | null;
  /** Vocabulary label for a membership role that is neither plain `member`
   *  nor research/clinical (e.g. "Core Faculty Fellow") — null otherwise. */
  membershipRoleLabel: string | null;
  /** #1570 — ASMS professorial rank ("Professor" / "Associate Professor" /
   *  "Assistant Professor"), or null for members without one. Powers the
   *  "Professorial rank" facet in the roster sidebar. */
  professorialRank: string | null;
  /** `Scholar.primaryOrgCode` (#2695) — bare ED institution code (`WCMC` home,
   *  `HSS`, `MSKCC`, …), or null when ED carries none. Powers the "Institution"
   *  facet in the roster sidebar; a Cornell (Ithaca) external member has no
   *  Scholar row and is bucketed client-side by `isExternal` instead. */
  primaryOrgCode: string | null;
  /** #962 — ALL public method families for this member, pmidCount desc. Facet
   *  membership reads this set. Present only when CENTER_METHODS_FACET is on AND
   *  the member has ≥1 public family; undefined otherwise (so the OFF-path payload
   *  carries nothing — no SEO leak). */
  methodFamilies?: CenterMemberFamily[];
  /** #962 — top-N (≤3) of `methodFamilies` for the compact per-row chips. */
  topMethods?: CenterMemberFamily[];
  /** D1 — this member's PUBLISHED curated diseases (`isDiseasePublished`),
   *  primary focus first then rank. Present only when CENTER_DISEASE_FACET is on
   *  AND the member has ≥1 published disease; undefined otherwise, so the
   *  OFF-path payload is byte-identical. Grouped (programmed-center) path only. */
  diseases?: CenterMemberDisease[];
};

/** A program section on the public roster (#552 § 6.2). */
export type CenterMemberGroup = {
  /** Program code, or null for the synthetic "Other" bucket (#1105 — the page
   *  link is suppressed for null / excluded codes). */
  code: string | null;
  label: string;
  members: CenterMemberHit[];
};

/**
 * #1105 — program codes that never get a dedicated page. Meyer Cancer Center's
 * `ZY` ("Non-aligned Clinical") is a catch-all bucket, not a real program, so it
 * is excluded from page generation and from the center page's program links.
 */
export const PROGRAM_PAGE_EXCLUDED_CODES: ReadonlySet<string> = new Set(["ZY"]);

/** #1105 — true when a program code is eligible for a dedicated page. */
export function isProgramPageEligible(code: string | null | undefined): boolean {
  return !!code && !PROGRAM_PAGE_EXCLUDED_CODES.has(code);
}

/**
 * #1105 — the center's page-eligible programs (the `CenterProgram` taxonomy
 * minus the excluded ZY catch-all), ordered, for the "Programs" nav on the
 * center page. Eligibility mirrors the program route (`getCenterProgram`), so
 * every link resolves to a real page. Tab-independent (taxonomy, not the
 * member roster), so the nav is stable across the Scholars/Publications tabs.
 */
export async function getCenterPrograms(
  centerCode: string,
): Promise<Array<{ code: string; label: string }>> {
  const rows = await prisma.centerProgram.findMany({
    where: { centerCode },
    orderBy: { sortOrder: "asc" },
    select: { code: true, label: true },
  });
  return rows.filter((r) => isProgramPageEligible(r.code));
}

/**
 * #552 Phase 4 — the public roster is either a flat, paginated list (centers
 * with no program taxonomy, today's behavior) or a single page of all active
 * members grouped under program-label headers (programmed centers). The two
 * shapes are discriminated by `mode` so the page renders each correctly.
 */
export type CenterMembersResult =
  | {
      mode: "flat";
      hits: CenterMemberHit[];
      total: number;
      /**
       * #2537 — 1-INDEXED display page (page 1 is the first page), matching
       * what `FlatMembers` (`center-members-client.tsx`) has always assumed
       * (`start = (page - 1) * pageSize + 1`) and what the URL's own `?page=`
       * param carries. Before #2537 this echoed the loader's INTERNAL
       * `opts.page` (0-indexed) instead, which is bug #2234 — page 1 (no
       * `?page=` at all) rendered "Showing -19–0". `getCenterMembers`'s
       * `opts.page` INPUT stays 0-indexed (unchanged, matches the sibling
       * `getDepartmentFaculty`/`getUnitMembersFiltered` convention) — only
       * this OUTPUT field changed. Grep every consumer of `.page` off a
       * `CenterMembersResult` before changing this convention again.
       */
      page: number;
      pageSize: number;
      /**
       * #2537/#2235 — whole-center counts per normalized role-category label
       * (same `formatRoleCategory` keys `RoleChipRow`'s `roleCategoryCounts`
       * prop expects), computed over the FULL active+carved member set (not
       * just the current page) — mirrors `departments.ts`'s
       * `roleCategoryCounts` (#17). Cornell (Ithaca) external members
       * (`roleCategory: null`) have no `formatRoleCategory` label of their
       * own, but for chip-partition purposes an external member IS an
       * affiliated, non-WCM faculty member — their count is folded into
       * `"Affiliated faculty"` so the chip counts add up to `total`.
       */
      roleCategoryCounts: Record<string, number>;
    }
  | {
      mode: "grouped";
      groups: CenterMemberGroup[];
      total: number;
    };

const MEMBERS_PAGE_SIZE = 20;

type CenterRow = {
  code: string;
  name: string;
  slug: string;
  description: string | null;
  url: string | null;
};

async function getCenterUncached(slug: string): Promise<CenterDetail | null> {
  const center = (await prisma.center.findUnique({
    where: { slug },
    select: {
      code: true,
      name: true,
      slug: true,
      description: true,
      url: true,
    },
  })) as CenterRow | null;
  if (!center) return null;

  // #540 — a retired (whole-unit-suppressed) center is a 404. Centers edit
  // their fields in-row, so no `field_override` merge happens here.
  if (await isUnitSuppressed("center", center.code, prisma)) return null;

  // #2542 Phase B — leadership is a LIST: every `leadership`-group,
  // `profileTitle`-eligible `OrgUnitRoleAssignment` row for this center,
  // joined to its vocabulary entry in ONE query (not one per role). Same
  // `role: { roleGroup: "leadership", profileTitle: true }` filter
  // `lib/api/profile.ts` uses for the scholar-profile title line, so the two
  // surfaces agree on who counts as a leader. A separate query rather than a
  // nested one: the assignment is polymorphic on (entityType, entityId) with
  // no FK to `center`, the same shape as `unit_admin` and for the same reason.
  // Ordered by the vocabulary's own `sortOrder` (director before co-director
  // before associate director), then the assignment's `sortOrder` (order
  // among multiple holders of the SAME role, e.g. co-directors), then `cwid`
  // as a final stable tiebreak.
  const assignments = await prisma.orgUnitRoleAssignment.findMany({
    where: {
      entityType: CENTER_ENTITY_TYPE,
      entityId: center.code,
      role: { roleGroup: "leadership", profileTitle: true },
    },
    select: {
      cwid: true,
      roleKey: true,
      interim: true,
      role: { select: { label: true } },
    },
    orderBy: [{ role: { sortOrder: "asc" } }, { sortOrder: "asc" }, { cwid: "asc" }],
  });

  type LeadershipSource = { cwid: string; roleKey: string; roleLabel: string; interim: boolean };
  const sources: LeadershipSource[] = assignments.map((a) => ({
    cwid: a.cwid,
    roleKey: a.roleKey,
    roleLabel: a.role.label,
    interim: a.interim,
  }));

  let leadership: CenterLeader[] = [];
  if (sources.length > 0) {
    const scholars = await prisma.scholar.findMany({
      where: { cwid: { in: sources.map((s) => s.cwid) } },
      select: {
        cwid: true,
        preferredName: true,
        primaryTitle: true,
        slug: true,
        roleCategory: true,
        deletedAt: true,
        status: true,
        hasHeadshot: true,
        campus: true,
      },
    });
    // A Cornell leader is stored under a NetID and named from `ExternalMember`.
    // Read it BEFORE the hidden-leader check: an Ithaca person can also have a
    // Scholar row (`campus: "ithaca"`, `status: "external"`), which that check
    // would drop. A WCM row always wins, so a hidden WCM leader stays hidden.
    const wcmCwids = new Set(scholars.filter((s) => s.campus !== "ithaca").map((s) => s.cwid));
    const cornell = isCornellDirectoryMembersEnabled()
      ? await loadExternalMembersByCuid(
          sources.map((s) => s.cwid).filter((c) => !wcmCwids.has(c)),
        )
      : new Map<string, ExternalMember>();
    for (const [cuid, m] of cornell) {
      if (m.source !== CORNELL_EXTERNAL_SOURCE) cornell.delete(cuid);
    }
    // #2260 — a hidden identity class (#536), soft-deleted or inactive leader
    // never gets a leader card. Keep it
    // out of BOTH `byCwid` and the ED fallback below, or the directory lookup
    // would bring the name back unlinked.
    const hiddenCwids = new Set(
      scholars.filter((s) => !isPublicLeader(s)).map((s) => s.cwid),
    );
    const byCwid = new Map(
      scholars.filter((s) => !hiddenCwids.has(s.cwid)).map((s) => [s.cwid, s]),
    );
    // A leader a superuser assigned who has no Scholar row (staff, e.g. CTSC's
    // Executive Director) is named from ED and rendered unlinked. Fail-soft: an
    // ED miss or outage drops just that card, as before this fallback existed.
    const directory = await directoryPeopleSafe(
      sources
        .map((s) => s.cwid)
        .filter((c) => !byCwid.has(c) && !hiddenCwids.has(c) && !cornell.has(c)),
    );
    leadership = sources.flatMap((s): CenterLeader[] => {
      const c = cornell.get(s.cwid);
      if (c) {
        return [
          {
            cwid: c.cuid,
            preferredName: c.displayName,
            primaryTitle: c.title,
            slug: null,
            // "" forces the initials avatar: WCM has no photo for a NetID.
            identityImageEndpoint: "",
            institution: "Cornell University",
            roleLabel: s.roleLabel,
            isInterim: s.interim,
          },
        ];
      }
      if (hiddenCwids.has(s.cwid)) return [];
      const d = byCwid.get(s.cwid);
      if (d) {
        return [
          {
            cwid: d.cwid,
            preferredName: d.preferredName,
            primaryTitle: d.primaryTitle,
            slug: d.slug,
            identityImageEndpoint: headshotUrl(d.cwid, d.hasHeadshot),
            roleLabel: s.roleLabel,
            isInterim: s.interim,
          },
        ];
      }
      const p = directory.get(s.cwid.toLowerCase());
      return p
        ? [
            {
              cwid: s.cwid,
              preferredName: p.name,
              primaryTitle: p.title,
              slug: null,
              identityImageEndpoint: identityImageEndpoint(s.cwid),
              roleLabel: s.roleLabel,
              isInterim: s.interim,
            },
          ]
        : [];
    });
  }

  // #552 Phase 4 — the header/tab "scholars" count reflects the active roster
  // (§ 3.3), not the denormalized `center.scholar_count` seed column, so a
  // lapsed member drops out of the count just as they drop off the roster.
  // #2202 — and it now carries the #536 carve, because the roster it labels does:
  // `getCenterMembersUncached` no longer loads a hidden identity class, so
  // counting the uncached member list would put "N scholars" above N−k rows.
  // #2271 — a `count()` cannot fail closed, and `publicRoleWhere()` is a denylist
  // that cannot express the `doctoral_student*` prefix, so a suffixed member used
  // to count here while being absent from the roster AND from the collaboration
  // graph. Select the raw column and count what `isPubliclyDisplayed` admits.
  const activeMemberCwids = await loadActiveCenterMemberCwids(center.code);
  const countRows =
    activeMemberCwids.length === 0
      ? []
      : await prisma.scholar.findMany({
          where: {
            cwid: { in: activeMemberCwids },
            deletedAt: null,
            status: "active",
            ...publicRoleWhere(),
          },
          select: { roleCategory: true },
        });
  // #2519 — a Cornell (Ithaca) external member has no `Scholar` row, so the
  // query above never sees them (no double-count risk). Add active
  // `source: "cornell-ithaca"` memberships so the hero count agrees with the
  // roster's rendered length (`getCenterMembersUncached`, #2235/#2237).
  // Also CTSC feed people with no SPS profile (`ctsc-feed-external`).
  const cornellMemberCount = await (async () => {
    const externalSources = enabledExternalMemberSources();
    const rows = await prisma.centerMembership.findMany({
      where: { centerCode: center.code },
      select: { source: true, startDate: true, endDate: true, membershipRoleKey: true },
    });
    const today = todayIso();
    return rows.filter(
      (r) => externalSources.includes(r.source) && isCenterMembershipActive(r, today),
    ).length;
  })();
  const scholarCount =
    countRows.filter((s) => isPubliclyDisplayed(s.roleCategory)).length + cornellMemberCount;

  return {
    code: center.code,
    name: center.name,
    slug: center.slug,
    description: center.description,
    url: center.url,
    leadership,
    scholarCount,
    hasExternalMembers: cornellMemberCount > 0,
  };
}

/**
 * Cached: center detail is viewer-independent and slow-changing (ETL/editor
 * updates, not per-request). Repeat + concurrent renders serve warm; the 15-min
 * fresh window is the dead `revalidate=21600` route intent realized at the data
 * layer (the route can't ISR-cache because it awaits searchParams).
 */
export function getCenter(slug: string): Promise<CenterDetail | null> {
  return cachedRead(`center:detail:${slug}`, () => getCenterUncached(slug));
}

type CenterScholarRow = {
  cwid: string;
  preferredName: string;
  slug: string;
  primaryTitle: string | null;
  primaryDepartment: string | null;
  roleCategory: string | null;
  overview: string | null;
  professorialRank: string | null;
  primaryOrgCode: string | null;
  hasHeadshot: boolean | null;
  department: { name: string } | null;
  division: { name: string } | null;
};

/** The badge label for a membership role, or null for plain `member` and for
 *  research/clinical (the existing type pill already covers those). */
function membershipRoleLabelFor(
  key: string | null,
  label: string | null | undefined,
): string | null {
  if (!key || key === MEMBER_ROLE_KEY || deriveMembershipType(key) !== null) return null;
  return label ?? null;
}

/** A hydrated WCM member row before the center-specific classification is
 *  attached: `DepartmentFacultyHit` plus the #1570 rank and #2695 institution
 *  the center facets read. */
type CenterScholarHit = DepartmentFacultyHit & {
  professorialRank: string | null;
  primaryOrgCode: string | null;
};

/** Hydrate scholar rows into `DepartmentFacultyHit`s (plus the #1570 professorial
 *  rank and the institution code the center facets read) with pub/grant counts. */
async function buildCenterMemberHits(
  rows: CenterScholarRow[],
): Promise<CenterScholarHit[]> {
  // #481(b) — `loadRosterCounts("center")` drops #160-suppressed grants from the
  // per-faculty badge so a hidden grant never inflates the count, keeping the
  // roster badge in agreement with the grants-list total. The same counts rank
  // the roster's "Most publications" / "Most grants" sorts.
  const { pubs: pubMap, grants: grantMap } = await loadRosterCounts(
    "center",
    rows.map((s) => s.cwid),
  );

  return rows.map((s) => ({
    cwid: s.cwid,
    preferredName: s.preferredName,
    slug: s.slug,
    primaryTitle: s.primaryTitle,
    divisionName: s.division?.name ?? null,
    departmentName: s.department?.name ?? s.primaryDepartment ?? "",
    identityImageEndpoint: headshotUrl(s.cwid, s.hasHeadshot),
    roleCategory: formatRoleCategory(s.roleCategory),
    roleCategoryRaw: s.roleCategory,
    overview: s.overview,
    professorialRank: s.professorialRank,
    primaryOrgCode: s.primaryOrgCode ?? null,
    pubCount: pubMap.get(s.cwid) ?? 0,
    grantCount: grantMap.get(s.cwid) ?? 0,
  }));
}

/**
 * Returns the active members of a center (§ 3.3), shaped as
 * `DepartmentFacultyHit` so `PersonRow` / `RoleChipRow` work unchanged.
 * `divisionName` is null on center members; `departmentName` falls back to the
 * scholar's `primaryDepartment` text when no FK department is resolved
 * (auto-promoted departments may have null deptCode for unmatched names). A
 * center with a program taxonomy and ≥1 programmed active member returns a
 * grouped, single-page shape (§ 6.2); otherwise a flat paginated list.
 */
async function getCenterMembersUncached(
  centerCode: string,
  opts: { page?: number; sort?: RosterSort } = {},
): Promise<CenterMembersResult> {
  const page = Math.max(0, opts.page ?? 0);
  const sort: RosterSort = opts.sort ?? "last";
  // #2537 — `page` above stays the INTERNAL 0-indexed slicing index (input
  // convention unchanged); `displayPage` is the 1-indexed value the flat-mode
  // `page` field now echoes. See the `CenterMembersResult` JSDoc.
  const displayPage = page + 1;
  const today = todayIso();
  const emptyFlat = {
    mode: "flat" as const,
    hits: [] as CenterMemberHit[],
    total: 0,
    page: displayPage,
    pageSize: MEMBERS_PAGE_SIZE,
    roleCategoryCounts: {} as Record<string, number>,
  };

  // §3.3 active filter — read every membership, keep the active ones, and
  // remember each one's program (grouping) + membership type (facet/badge).
  const memberships = (await prisma.centerMembership.findMany({
    where: { centerCode },
    select: {
      cwid: true,
      membershipType: true,
      membershipRoleKey: true,
      roleVocabulary: { select: { label: true } },
      programCode: true,
      startDate: true,
      endDate: true,
      source: true,
    },
  })) as Array<{
    cwid: string;
    membershipType: CenterMembershipType | null;
    membershipRoleKey: string | null;
    roleVocabulary: { label: string } | null;
    programCode: string | null;
    startDate: Date | null;
    endDate: Date | null;
    source: string;
  }>;
  const activeMemberships = memberships.filter((m) =>
    isCenterMembershipActive(m, today),
  );
  const activeCwids = activeMemberships.map((m) => m.cwid);
  if (activeCwids.length === 0) return emptyFlat;

  // Per-cwid vocabulary role label (independent of source — a Cornell row's
  // `membershipRoleKey` resolves the same way as a WCM row's).
  const membershipRoleLabelByCwid = new Map<string, string | null>();
  for (const m of activeMemberships) {
    membershipRoleLabelByCwid.set(
      m.cwid,
      membershipRoleLabelFor(m.membershipRoleKey, m.roleVocabulary?.label),
    );
  }

  // #2519 — Cornell (Ithaca) render union. Off (or no cornell rows on this
  // center) ⇒ `cornellHits` is `[]` and every branch below is byte-identical
  // to today. Cornell members are always active (no date window narrows
  // them further than presence — `isCenterMembershipActive` above already
  // ran on their row, same as a WCM row's).
  let cornellHits: CenterMemberHit[] = [];
  {
    const externalSources = enabledExternalMemberSources();
    const cornellCwids = activeMemberships
      .filter((m) => externalSources.includes(m.source))
      .map((m) => m.cwid);
    if (cornellCwids.length > 0) {
      const externalByCuid = await loadExternalMembersByCuid(cornellCwids);
      cornellHits = cornellCwids
        .map((cwid) => externalByCuid.get(cwid))
        .filter((m): m is NonNullable<typeof m> => m !== undefined)
        .map((m): CenterMemberHit => ({
          ...buildExternalMemberHit(m),
          membershipType: null,
          membershipRoleLabel: membershipRoleLabelByCwid.get(m.cuid) ?? null,
          professorialRank: null,
          primaryOrgCode: null,
        }));
    }
  }

  // Per-cwid membership type, attached to each hit so the facet sidebar +
  // row badge don't need a second query.
  const membershipTypeByCwid = new Map<string, CenterMembershipType | null>();
  for (const m of activeMemberships) {
    membershipTypeByCwid.set(m.cwid, m.membershipType);
  }
  const attachType = (hs: CenterScholarHit[]): CenterMemberHit[] =>
    hs.map((h) => ({
      ...h,
      membershipType: membershipTypeByCwid.get(h.cwid) ?? null,
      membershipRoleLabel: membershipRoleLabelByCwid.get(h.cwid) ?? null,
    }));

  // #962 — layer PUBLIC method families onto already-built hits (GROUPED path
  // only). The surface flag is passed to the (hoisted) loader: when off the fetch
  // is a no-op (empty map) and the hits pass through byte-identical to today, so
  // no `if (flag)` branch is needed at the call site.
  const attachMethods = async (hits: CenterMemberHit[]): Promise<CenterMemberHit[]> => {
    const famByCwid = await loadPublicFamiliesForMembers(hits.map((h) => h.cwid), {
      enabled: isCenterMethodsFacetEnabled(),
    });
    if (famByCwid.size === 0) return hits; // flag off OR no public families
    return hits.map((h) => {
      const families = famByCwid.get(h.cwid);
      if (!families || families.length === 0) return h;
      return {
        ...h,
        methodFamilies: families,
        topMethods: families.slice(0, ROSTER_ROW_METHODS_CAP),
      };
    });
  };

  // D1 — layer PUBLISHED curated diseases onto already-built hits (GROUPED path
  // only: the grouped roster is the data-driven Cancer-Center gate, a center
  // with a `CenterProgram` taxonomy, the same one `unit-edit-context.ts` uses,
  // since `CancerCenterDisease*` rows carry no center column). Flag off ⇒ no
  // query at all and the hits pass through unchanged. One batched read of the
  // roster's assignments + decisions, then the shared publish predicate.
  const attachDiseases = async (hits: CenterMemberHit[]): Promise<CenterMemberHit[]> => {
    if (!isCenterDiseaseFacetEnabled() || hits.length === 0) return hits;
    const cwids = hits.map((h) => h.cwid);
    const [center, assignments, decisions] = await Promise.all([
      prisma.center.findUnique({
        where: { code: centerCode },
        select: { diseaseAutoPublish: true },
      }),
      prisma.cancerCenterDiseaseAssignment.findMany({
        where: { cwid: { in: cwids } },
        select: { cwid: true, diseaseCode: true, rank: true, focus: true, confidence: true },
      }),
      prisma.cancerCenterDiseaseDecision.findMany({
        where: { cwid: { in: cwids } },
        select: { cwid: true, diseaseCode: true, decision: true },
      }),
    ]);
    const byCwid = buildPublishedDiseasesByCwid(
      assignments,
      decisions,
      center?.diseaseAutoPublish ?? false,
    );
    if (byCwid.size === 0) return hits;
    return hits.map((h) => {
      const diseases = byCwid.get(h.cwid);
      return diseases && diseases.length > 0 ? { ...h, diseases } : h;
    });
  };

  // edge 10 — drop dormant / soft-deleted scholars from the public roster.
  // #2202 — plus the #536 identity-class carve. ONE query drives `total`, the
  // flat page slice AND the grouped-by-program branch, so all three shrink
  // together; `getCenterProgram`'s `scholarCount` reads `members.length` off
  // this same result and follows for free.
  // #2271 — plus the fail-closed pass on the RAW column below, since the
  // where-clause is a denylist that cannot express the `doctoral_student*`
  // prefix and an out-of-band suffix passes it.
  const loaded = (await prisma.scholar.findMany({
    where: {
      cwid: { in: activeCwids },
      deletedAt: null,
      status: "active",
      ...publicRoleWhere(),
    },
    orderBy: [{ preferredName: "asc" }],
    select: {
      cwid: true,
      preferredName: true,
      slug: true,
      primaryTitle: true,
      primaryDepartment: true,
      roleCategory: true,
      overview: true,
      professorialRank: true,
      primaryOrgCode: true,
      hasHeadshot: true,
      department: { select: { name: true } },
      division: { select: { name: true } },
    },
  })) as CenterScholarRow[];
  const scholars = loaded.filter((s) => isPubliclyDisplayed(s.roleCategory));
  // Order by surname, then full name (last-name-first), matching the People
  // search "Last name (A–Z)" sort. `preferredName` is "Given … Last", so the
  // DB's name sort would order by first name; re-sort by the extracted surname.
  scholars.sort(
    (a, b) =>
      extractLastNameSort(a.preferredName).localeCompare(
        extractLastNameSort(b.preferredName),
      ) || a.preferredName.localeCompare(b.preferredName),
  );
  const total = scholars.length;
  if (total === 0 && cornellHits.length === 0) return emptyFlat;

  // #2537/#2235 — whole-center role-category counts, over the FULL carved WCM
  // member set (`scholars`, pre-slice) — not the DB again: `scholars` already
  // IS that set (it also drives `total`), so this is an in-memory reduce, not
  // an extra query, and stays in lockstep with `total` by construction (mirrors
  // `departments.ts`'s `roleCategoryCounts`, #17). Cornell external members
  // carry `roleCategory: null` (no `formatRoleCategory` label of their own),
  // but they ARE affiliated, non-WCM faculty for chip purposes, so they're
  // tallied into "Affiliated faculty" below instead of left in no group.
  const roleCategoryCounts: Record<string, number> = {};
  for (const s of scholars) {
    const label = formatRoleCategory(s.roleCategory);
    if (label === null) continue;
    roleCategoryCounts[label] = (roleCategoryCounts[label] ?? 0) + 1;
  }
  // Only Cornell externals are faculty; a CTSC plain name (trainees, staff,
  // outside investigators) has no known role and sits in no role chip.
  const cornellFacultyCount = cornellHits.filter((h) => h.externalProfileUrl).length;
  if (cornellFacultyCount > 0) {
    roleCategoryCounts["Affiliated faculty"] =
      (roleCategoryCounts["Affiliated faculty"] ?? 0) + cornellFacultyCount;
  }

  // Is this a programmed center with at least one active programmed member?
  // (§6.2 / edge 9 — zero programmed actives renders flat, never an empty
  //  taxonomy.) Only then do we group.
  const programByCwid = new Map<string, string | null>();
  for (const m of activeMemberships) programByCwid.set(m.cwid, m.programCode);
  const programs = (await prisma.centerProgram.findMany({
    where: { centerCode },
    orderBy: [{ sortOrder: "asc" }, { label: "asc" }],
    select: { code: true, label: true },
  })) as Array<{ code: string; label: string }>;
  const programmed =
    programs.length > 0 &&
    scholars.some((s) => programByCwid.get(s.cwid) != null);

  if (!programmed) {
    // Flat, paginated list. Unit Page v2 — ranked by the roster toolbar sort
    // over the WHOLE roster (WCM + #2519 Cornell externals interleave), then
    // only this page is hydrated. Counts are loaded only for a count sort.
    const counts =
      sort === "last" ? null : await loadRosterCounts("center", scholars.map((s) => s.cwid));
    type FlatItem = RankableRosterEntry & { row?: CenterScholarRow; ext?: CenterMemberHit };
    const items: FlatItem[] = [
      ...scholars.map((s) => ({
        cwid: s.cwid,
        preferredName: s.preferredName,
        primaryTitle: s.primaryTitle,
        pubCount: counts?.pubs.get(s.cwid) ?? 0,
        grantCount: counts?.grants.get(s.cwid) ?? 0,
        row: s,
      })),
      ...cornellHits.map((h) => ({
        cwid: h.cwid,
        preferredName: h.preferredName,
        primaryTitle: h.primaryTitle,
        pubCount: 0,
        grantCount: 0,
        ext: h,
      })),
    ];
    const pageItems = rankRoster(items, { sort }).slice(
      page * MEMBERS_PAGE_SIZE,
      (page + 1) * MEMBERS_PAGE_SIZE,
    );
    const wcmHits = attachType(
      await buildCenterMemberHits(pageItems.flatMap((i) => (i.row ? [i.row] : []))),
    );
    const wcmByCwid = new Map(wcmHits.map((h) => [h.cwid, h]));
    const hits = pageItems
      .map((i) => i.ext ?? wcmByCwid.get(i.cwid))
      .filter((h): h is CenterMemberHit => h !== undefined);
    return {
      mode: "flat",
      hits,
      total: items.length,
      page: displayPage,
      pageSize: MEMBERS_PAGE_SIZE,
      roleCategoryCounts,
    };
  }

  // Grouped: all active members on one page (#552 §6.2; decision: grouped =
  // single page). Members bucket under their program in (sortOrder, label)
  // order; anything not placed in a program (null program, or a stale code)
  // falls into an "Other" group rendered last, header only if non-empty
  // (edge 8).
  // #962 — GROUPED path only: attach public method families for the facet +
  // chips. (The flat path above is left untouched, scope constraint C.)
  const hits = await attachDiseases(
    await attachMethods(attachType(await buildCenterMemberHits(scholars))),
  );
  const hitByCwid = new Map(hits.map((h) => [h.cwid, h]));
  const placed = new Set<string>();
  const groups: CenterMemberGroup[] = [];
  for (const p of programs) {
    const members = scholars
      .filter((s) => programByCwid.get(s.cwid) === p.code)
      .map((s) => hitByCwid.get(s.cwid))
      .filter((h): h is CenterMemberHit => Boolean(h));
    if (members.length > 0) {
      members.forEach((h) => placed.add(h.cwid));
      groups.push({ code: p.code, label: p.label, members });
    }
  }
  // #2519 — Cornell members never carry a `programCode` (the roster route's
  // Cornell-add branch never parses the extended fields), so they always
  // land in "Other" alongside any unplaced WCM member, sorted by surname
  // with them (`extractLastNameSort`, same as the flat-path merge above).
  // Zero cornell hits ⇒ this is a no-op concat + a re-sort of an
  // already-sorted array (`hits` was already surname-ordered on the way in).
  const other = [...hits.filter((h) => !placed.has(h.cwid)), ...cornellHits].sort(
    (a, b) =>
      extractLastNameSort(a.preferredName).localeCompare(
        extractLastNameSort(b.preferredName),
      ) || a.preferredName.localeCompare(b.preferredName),
  );
  if (other.length > 0) groups.push({ code: null, label: "Other", members: other });

  return { mode: "grouped", groups, total: total + cornellHits.length };
}

/**
 * Cached: the roster (esp. the grouped, all-members-on-one-page branch for
 * programmed centers like Meyer — the heaviest viewer-independent read on the
 * page) keyed by page so each pagination slice caches independently.
 */
export function getCenterMembers(
  centerCode: string,
  opts: { page?: number; sort?: RosterSort } = {},
): Promise<CenterMembersResult> {
  const page = Math.max(0, opts.page ?? 0);
  const sort: RosterSort = opts.sort ?? "last";
  // The grouped (programmed) shape ignores `sort` server-side — its sections are
  // sorted in the browser — so a grouped center caches one entry per sort; the
  // flat shape is ranked here.
  return cachedRead(`center:members:${centerCode}:${page}:${sort}`, () =>
    getCenterMembersUncached(centerCode, { page, sort }),
  ).then(attachCenterTopMesh);
}

/**
 * Unit Page v2 — attach TOPICS chips AFTER the cached roster read (so a degraded
 * OpenSearch empty is never baked into the swr entry): ONE lookup for every
 * member on the page, flat or grouped.
 */
async function attachCenterTopMesh(result: CenterMembersResult): Promise<CenterMembersResult> {
  if (result.mode === "flat") {
    return { ...result, hits: await attachTopMesh(result.hits) };
  }
  const cwids = result.groups.flatMap((g) =>
    g.members.filter((m) => !m.isExternal).map((m) => m.cwid),
  );
  const mesh = await loadTopMeshForMembers(cwids);
  return {
    ...result,
    groups: result.groups.map((g) => ({ ...g, members: withTopMesh(g.members, mesh) })),
  };
}

/**
 * Unit Page v2 — the cached whole-roster INDEX a center's flat roster route
 * ranks, filters and paginates from. One entry per active member (§ 3.3
 * window): WCM members through the same carve as `getCenterMembersUncached`
 * (`deletedAt: null, status: "active", ...publicRoleWhere()` plus the #2271
 * fail-closed `isPubliclyDisplayed` re-check on the raw column), plus every
 * enabled external member source (#2519 Cornell, CTSC feed) with its pre-built
 * hit. Pub/grant counts (`loadRosterCounts("center")`) are a second cached read,
 * loaded only for a count sort. Keys sit under `center:` so unit-edit busts
 * clear them.
 */
type CenterRosterEntry = RankableRosterEntry & {
  primaryTitle: string | null;
  /** RAW `scholar.role_category`; null on externals. */
  roleCategory: string | null;
  lastKey: string;
  membershipType: CenterMembershipType | null;
  membershipRoleLabel: string | null;
  /** External members only: their source + finished hit (no Scholar row). */
  externalSource?: string;
  externalHit?: CenterMemberHit;
};

async function loadCenterRosterBaseUncached(centerCode: string): Promise<CenterRosterEntry[]> {
  const today = todayIso();
  const memberships = (await prisma.centerMembership.findMany({
    where: { centerCode },
    select: {
      cwid: true,
      membershipType: true,
      membershipRoleKey: true,
      roleVocabulary: { select: { label: true } },
      startDate: true,
      endDate: true,
      source: true,
    },
  })) as Array<{
    cwid: string;
    membershipType: CenterMembershipType | null;
    membershipRoleKey: string | null;
    roleVocabulary: { label: string } | null;
    startDate: Date | null;
    endDate: Date | null;
    source: string;
  }>;
  const active = memberships.filter((m) => isCenterMembershipActive(m, today));
  if (active.length === 0) return [];
  const byCwid = new Map(active.map((m) => [m.cwid, m]));
  const classify = (cwid: string) => {
    const m = byCwid.get(cwid);
    return {
      membershipType: m?.membershipType ?? null,
      membershipRoleLabel: m
        ? membershipRoleLabelFor(m.membershipRoleKey, m.roleVocabulary?.label)
        : null,
    };
  };

  const loaded = (await prisma.scholar.findMany({
    where: {
      cwid: { in: active.map((m) => m.cwid) },
      deletedAt: null,
      status: "active",
      ...publicRoleWhere(),
    },
    select: { cwid: true, preferredName: true, primaryTitle: true, roleCategory: true },
  })) as Array<{
    cwid: string;
    preferredName: string | null;
    primaryTitle: string | null;
    roleCategory: string | null;
  }>;
  const entries: CenterRosterEntry[] = loaded
    .filter((s) => isPubliclyDisplayed(s.roleCategory))
    .map((s) => ({
      cwid: s.cwid,
      preferredName: s.preferredName ?? "",
      primaryTitle: s.primaryTitle ?? null,
      roleCategory: s.roleCategory ?? null,
      lastKey: extractLastNameSort(s.preferredName ?? ""),
      pubCount: 0,
      grantCount: 0,
      ...classify(s.cwid),
    }));

  const externalSources = enabledExternalMemberSources();
  const externalRows = active.filter((m) => externalSources.includes(m.source));
  if (externalRows.length > 0) {
    const externalByCuid = await loadExternalMembersByCuid(externalRows.map((m) => m.cwid));
    for (const row of externalRows) {
      const m = externalByCuid.get(row.cwid);
      if (!m) continue;
      const cls = classify(m.cuid);
      const hit: CenterMemberHit = {
        ...buildExternalMemberHit(m),
        membershipType: null,
        membershipRoleLabel: cls.membershipRoleLabel,
        professorialRank: null,
        primaryOrgCode: null,
      };
      entries.push({
        cwid: hit.cwid,
        preferredName: hit.preferredName,
        primaryTitle: hit.primaryTitle,
        roleCategory: null,
        lastKey: extractLastNameSort(hit.preferredName),
        pubCount: 0,
        grantCount: 0,
        membershipType: null,
        membershipRoleLabel: cls.membershipRoleLabel,
        externalSource: row.source,
        externalHit: hit,
      });
    }
  }
  return entries;
}

async function loadCenterRosterIndex(
  centerCode: string,
  opts: { withCounts?: boolean } = {},
): Promise<CenterRosterEntry[]> {
  const base = await cachedRead(`center:roster-base:${centerCode}`, () =>
    loadCenterRosterBaseUncached(centerCode),
  );
  if (!opts.withCounts) return [...base];
  const wcmCwids = base.filter((e) => !e.externalHit).map((e) => e.cwid);
  const counts = await cachedRead(`center:roster-counts:${centerCode}`, async () => {
    const { pubs, grants } = await loadRosterCounts("center", wcmCwids);
    return wcmCwids.map((c): [string, number, number] => [
      c,
      pubs.get(c) ?? 0,
      grants.get(c) ?? 0,
    ]);
  });
  const byCwid = new Map(counts.map(([c, p, g]) => [c, { p, g }]));
  return base.map((e) => {
    const c = byCwid.get(e.cwid);
    return c ? { ...e, pubCount: c.p, grantCount: c.g } : e;
  });
}

/**
 * #2537 / Unit Page v2 — one page of a center's ACTIVE members, optionally
 * filtered to a role-category GROUP (`?type=`) and/or a name/title query
 * (`?q=`), in the roster toolbar's sort (`?sort=`, default surname A–Z).
 * Backs the same uncacheable `/api/units/[kind]/[code]/members` route as
 * `getUnitMembersFiltered` (dept/division); centers get their OWN function
 * because center membership is sourced from `CenterMembership` + § 3.3's
 * active-date window rather than a `deptCode`/`divCode` column.
 *
 * Same PAGE contract as `UnitMembersByMethodsResult` (0-indexed `page`, size
 * `MEMBERS_PAGE_SIZE`) — NOT the 1-indexed convention `CenterMembersResult`'s
 * flat mode uses; those are two different consumers (see that type's JSDoc).
 *
 * Gating mirrors the flat SSR roster exactly (see `loadCenterRosterIndex`).
 * External members: with no role group, every enabled external source is
 * included, as the flat SSR roster does. `roleGroup === "Affiliated faculty"`
 * keeps only the Cornell (Ithaca) externals (#2519) — an external member
 * carries no `roleCategory` for `groupToRawValues`'s filter, so it is matched
 * on source instead; every other role group excludes externals.
 *
 * `roleCategoryCounts` is computed over the query-filtered set BEFORE the role
 * group narrows it (Cornell faculty folded into "Affiliated faculty", as the
 * SSR roster does), so the Appointment pills keep whole-set counts while a
 * name query is active.
 */
export type CenterMembersByTypeResult = {
  hits: CenterMemberHit[];
  total: number;
  /** 0-indexed — see the doc comment above. */
  page: number;
  pageSize: number;
  roleCategoryCounts?: Record<string, number>;
};

export async function getCenterMembersFiltered(
  centerCode: string,
  filter: { roleGroup?: RoleGroupLabel; sort?: RosterSort; q?: string },
  page: number,
): Promise<CenterMembersByTypeResult> {
  const safePage = Math.max(0, page);
  const empty: CenterMembersByTypeResult = {
    hits: [],
    total: 0,
    page: safePage,
    pageSize: MEMBERS_PAGE_SIZE,
  };
  const sort: RosterSort = filter.sort ?? "last";
  const q = normalizeRosterQuery(filter.q);
  const rawValues = filter.roleGroup ? groupToRawValues(filter.roleGroup) : null;
  if (rawValues && rawValues.length === 0) return empty;

  const index = await loadCenterRosterIndex(centerCode, { withCounts: sort !== "last" });
  if (index.length === 0) return empty;

  const scoped = index.filter((e) => matchesRosterQuery(e, q));
  const roleCategoryCounts: Record<string, number> = {};
  for (const e of scoped) {
    if (e.externalHit) {
      // Only Cornell externals are faculty; a CTSC plain name has no role.
      if (e.externalHit.externalProfileUrl) {
        roleCategoryCounts["Affiliated faculty"] =
          (roleCategoryCounts["Affiliated faculty"] ?? 0) + 1;
      }
      continue;
    }
    const label = formatRoleCategory(e.roleCategory);
    if (label === null) continue;
    roleCategoryCounts[label] = (roleCategoryCounts[label] ?? 0) + 1;
  }

  const filtered = rawValues
    ? scoped.filter((e) =>
        e.externalHit
          ? filter.roleGroup === "Affiliated faculty" &&
            e.externalSource === CORNELL_EXTERNAL_SOURCE
          : e.roleCategory !== null && rawValues.includes(e.roleCategory),
      )
    : scoped;
  const ranked = rankRoster(filtered, { sort });
  const total = ranked.length;
  const slice = ranked.slice(safePage * MEMBERS_PAGE_SIZE, (safePage + 1) * MEMBERS_PAGE_SIZE);
  if (slice.length === 0) {
    return { hits: [], total, page: safePage, pageSize: MEMBERS_PAGE_SIZE, roleCategoryCounts };
  }

  // Hydrate only this page's WCM rows, re-applying the carve (+ #2271 re-check
  // and the role group) on the query that actually emits names.
  const pageCwids = slice.filter((e) => !e.externalHit).map((e) => e.cwid);
  // TOPICS chips: one people-index lookup for the page, in parallel with the
  // row query (fail-soft to an empty map).
  const meshPromise = loadTopMeshForMembers(pageCwids);
  const rows =
    pageCwids.length === 0
      ? []
      : ((await prisma.scholar.findMany({
          where: {
            cwid: { in: pageCwids },
            deletedAt: null,
            status: "active",
            ...(rawValues ? { roleCategory: { in: rawValues } } : {}),
            ...publicRoleWhere(),
          },
          select: {
            cwid: true,
            preferredName: true,
            slug: true,
            primaryTitle: true,
            primaryDepartment: true,
            roleCategory: true,
            overview: true,
            professorialRank: true,
            primaryOrgCode: true,
            hasHeadshot: true,
            department: { select: { name: true } },
            division: { select: { name: true } },
          },
        })) as CenterScholarRow[]);
  const rowByCwid = new Map(
    rows.filter((r) => isPubliclyDisplayed(r.roleCategory)).map((r) => [r.cwid, r]),
  );
  const orderedRows = pageCwids
    .map((c) => rowByCwid.get(c))
    .filter((r): r is CenterScholarRow => r !== undefined);
  const entryByCwid = new Map(slice.map((e) => [e.cwid, e]));
  const wcmHits = new Map(
    (await buildCenterMemberHits(orderedRows)).map((h): [string, CenterMemberHit] => [
      h.cwid,
      {
        ...h,
        membershipType: entryByCwid.get(h.cwid)?.membershipType ?? null,
        membershipRoleLabel: entryByCwid.get(h.cwid)?.membershipRoleLabel ?? null,
      },
    ]),
  );
  const hits = withTopMesh(
    slice
      .map((e) => e.externalHit ?? wcmHits.get(e.cwid))
      .filter((h): h is CenterMemberHit => h !== undefined),
    await meshPromise,
  );
  return { hits, total, page: safePage, pageSize: MEMBERS_PAGE_SIZE, roleCategoryCounts };
}

/** @deprecated Unit Page v2 — kept for existing callers/tests; the route calls
 *  `getCenterMembersFiltered` with the toolbar's sort + query too. */
export async function getCenterMembersByType(
  centerCode: string,
  roleGroup: RoleGroupLabel,
  page: number,
): Promise<CenterMembersByTypeResult> {
  return getCenterMembersFiltered(centerCode, { roleGroup }, page);
}

/** #1105 — a program leader for the program page hero (LeaderCard shape). */
export type ProgramLeader = {
  cwid: string;
  preferredName: string;
  /** Profile slug, or null for an external leader (no WCM scholar to link). */
  slug: string | null;
  primaryTitle: string | null;
  identityImageEndpoint: string;
  /** Interim/acting qualifier — renders "Interim Leader". */
  isInterim: boolean;
  /** #1570 — "leader" (a program lead) or "coe_liaison" (rendered as a separate
   *  "COE Liaison" card AFTER the leaders). Mirrors `OrgUnitRoleAssignment.roleKey`. */
  role: "leader" | "coe_liaison";
  /** #2558 — the vocabulary entry's display label (`OrgUnitRole.label`),
   *  formatted with the Interim qualifier via `formatLeadershipTitle` — except
   *  a role carrying an `expansion` (today only `coe_liaison`), which never
   *  gets it: a COE Liaison has never rendered "Interim" (#1570), regardless
   *  of the assignment's own `interim` value. Passed to `LeaderCard` as `role`;
   *  never hardcoded here. */
  roleLabel: string;
  /** #2558 — the vocabulary entry's `OrgUnitRole.expansion`, e.g. "Community
   *  Outreach & Engagement" for "COE Liaison" — null for a role with no long
   *  form. Passed to `LeaderCard` to render the `<abbr>` a11y affordance,
   *  sourced from the vocabulary rather than a hardcoded constant. */
  expansion: string | null;
};

/** #1105 — a dedicated per-program page detail. */
export type CenterProgramDetail = {
  center: { code: string; name: string; slug: string };
  program: { code: string; label: string; description: string | null };
  /** #1117 — the program's leaders, in display order. A program may be co-led,
   *  so this is a list (empty when no leader is set or none resolve). */
  leaders: ProgramLeader[];
  /** Active members of THIS program, shaped for `PersonRow`. */
  members: CenterMemberHit[];
  scholarCount: number;
};

/**
 * #1105/#1117 — assemble the dedicated page for a single center program, modeled
 * on `getDivision`. Resolves the center by slug, the program by code (the `ZY`
 * "Non-aligned Clinical" catch-all and any other excluded code are NOT pages →
 * null), the program's leaders (#1117 — 0..N `OrgUnitRoleAssignment` rows,
 * `entityType: "center_program"`, #2558 migrated off the retired per-program
 * leader table — each `cwid` → WCM scholar, else the
 * `lib/external-leaders.ts` fallback keyed `<centerCode>:<programCode>`;
 * unresolvable cwids are dropped), and the program's ACTIVE members (reusing
 * the §3.3 `getCenterMembers` grouping, filtered to this program). Returns null
 * when the center/program doesn't exist, the center is whole-unit-suppressed
 * (#540, via `getCenter`), or the code is excluded. The route additionally
 * gates the whole surface behind `CENTER_PROGRAM_PAGES`.
 *
 * Membership is sourced DIRECTLY from Prisma (via `getCenterMembers`), NEVER
 * from the search index — per #1074/#1076 no `centerProgram:` key exists there.
 */
export async function getCenterProgram(
  centerSlug: string,
  code: string,
): Promise<CenterProgramDetail | null> {
  if (!isProgramPageEligible(code)) return null;

  // `getCenter` enforces the #540 whole-unit-suppression 404 + resolves the slug.
  const center = await getCenter(centerSlug);
  if (!center) return null;

  const program = await prisma.centerProgram.findUnique({
    where: { centerCode_code: { centerCode: center.code, code } },
    select: { code: true, label: true, description: true },
  });
  if (!program) return null;

  // Leaders (#1117) + COE liaisons (#1570) — 0..N `OrgUnitRoleAssignment` rows
  // in display order, joined to the vocabulary in ONE query (mirrors
  // `getCenterUncached`'s `CenterLeader` query above): label, sortOrder, and
  // the COE `expansion` all come from `OrgUnitRole`, never hardcoded. Ordered
  // by the vocabulary's own `sortOrder` (leader=10 before coe_liaison=20, NOT
  // alphabetically — "coe_liaison" sorts BEFORE "leader" lexically), then the
  // assignment's own `sortOrder` (order among co-leaders), then `cwid` as a
  // stable tiebreak. The assignment carries no FK to `CenterProgram` — it is
  // polymorphic on (entityType, entityId), same shape as `unit_admin`.
  const entityId = `${center.code}:${code}`;
  const assignments = await prisma.orgUnitRoleAssignment.findMany({
    where: { entityType: CENTER_PROGRAM_ENTITY_TYPE, entityId },
    select: {
      cwid: true,
      interim: true,
      roleKey: true,
      sortOrder: true,
      role: { select: { label: true, expansion: true } },
    },
    orderBy: [{ role: { sortOrder: "asc" } }, { sortOrder: "asc" }, { cwid: "asc" }],
  });

  // Each `cwid` resolves to a WCM scholar (profile-linked) or the
  // external-leader fallback keyed `<centerCode>:<programCode>` (used only when
  // that entry names THIS cwid). A cwid that resolves to neither is dropped —
  // never fabricate a name.
  let leaders: ProgramLeader[] = [];
  if (assignments.length > 0) {
    const scholars = await prisma.scholar.findMany({
      where: { cwid: { in: assignments.map((a) => a.cwid) } },
      select: {
        cwid: true,
        preferredName: true,
        slug: true,
        primaryTitle: true,
        roleCategory: true,
        deletedAt: true,
        status: true,
        hasHeadshot: true,
      },
    });
    const scholarByCwid = new Map(scholars.map((s) => [s.cwid, s]));
    const ext = EXTERNAL_LEADERS[`${center.code}:${code}`];
    leaders = assignments.flatMap((row): ProgramLeader[] => {
      const role: "leader" | "coe_liaison" = row.roleKey === "coe_liaison" ? "coe_liaison" : "leader";
      // A role carrying an `expansion` (today only `coe_liaison`) never gets
      // the Interim prefix — #1570, unchanged by this migration.
      const roleLabel = row.role.expansion
        ? row.role.label
        : formatLeadershipTitle(row.role.label, row.interim);
      const scholar = scholarByCwid.get(row.cwid);
      // #2260 — a hidden identity class (#536), soft-deleted or inactive leader
      // is dropped, never routed to `ext`.
      if (scholar && !isPublicLeader(scholar)) return [];
      if (scholar) {
        return [
          {
            cwid: scholar.cwid,
            preferredName: scholar.preferredName,
            slug: scholar.slug,
            primaryTitle: scholar.primaryTitle,
            identityImageEndpoint: headshotUrl(scholar.cwid, scholar.hasHeadshot),
            isInterim: row.interim,
            role,
            roleLabel,
            expansion: row.role.expansion,
          },
        ];
      }
      if (ext && ext.cwid === row.cwid) {
        return [
          {
            cwid: ext.cwid,
            preferredName: ext.name,
            slug: null,
            primaryTitle: ext.primaryTitle,
            identityImageEndpoint: identityImageEndpoint(ext.cwid),
            isInterim: row.interim,
            role,
            roleLabel,
            expansion: row.role.expansion,
          },
        ];
      }
      return [];
    });
  }

  // Members of THIS program — reuse the §3.3 grouped roster and pluck this
  // program's group (active-gated, soft-delete-filtered already).
  const roster = await getCenterMembers(center.code);
  const members =
    roster.mode === "grouped"
      ? (roster.groups.find((g) => g.code === code)?.members ?? [])
      : [];

  return {
    center: { code: center.code, name: center.name, slug: center.slug },
    program: { code: program.code, label: program.label, description: program.description },
    leaders,
    members,
    scholarCount: members.length,
  };
}

const PUB_PAGE_SIZE = 20;

/**
 * Paginated publications surface for the center "Publications" tab. A
 * publication qualifies when it has at least one confirmed author whose CWID
 * is in the center's membership list. Sort options match the dept tab.
 *
 * Returns the same shape as `getDeptPublicationsList` so `DeptPublicationsList`
 * can render this surface unchanged (component is structurally generic; only
 * the name is dept-flavored).
 */
async function getCenterPublicationsListUncached(
  centerCode: string,
  opts: PubListOpts = {},
): Promise<DeptListPubResult> {
  // SEARCH_PUBS_TRANSLATIONAL_STAGE_FACET — the card's stage badge.
  const includeStage = resolveSearchPubsTranslationalStageFacet();
  const page = Math.max(0, opts.page ?? 0);
  const sort: PubSort = opts.sort ?? "newest";

  const memberCwids = await loadActiveCenterMemberCwids(centerCode);
  if (memberCwids.length === 0) {
    return { hits: [], total: 0, page, pageSize: PUB_PAGE_SIZE };
  }

  // #1505 — push center membership into the page query/count via an
  // `authors: { some }` relation filter instead of materializing every distinct
  // member pmid; invert suppression (see resolveUnitDarkPmids). #356 — total and
  // the page window are both computed over this visible set. `opts.area`
  // narrows to one research area (the hero pill's "See all").
  const membership = { cwid: { in: memberCwids } };
  const suppressions = await loadAllPublicationSuppressions(prisma);
  const unitDarkPmids = await resolveUnitDarkPmids(suppressions, membership, prisma);
  const visibleWhere = unitPublicationWhere({
    membership,
    darkPmids: unitDarkPmids,
    area: opts.area,
    stage: opts.stage,
  });
  const total = await prisma.publication.count({ where: visibleWhere });
  if (total === 0) {
    return { hits: [], total: 0, page, pageSize: PUB_PAGE_SIZE };
  }

  const orderBy =
    sort === "most_cited"
      ? [{ citationCount: "desc" as const }, { pmid: "asc" as const }]
      : [{ dateAddedToEntrez: "desc" as const }, { pmid: "asc" as const }];

  const pubs = await prisma.publication.findMany({
    where: visibleWhere,
    orderBy,
    skip: page * PUB_PAGE_SIZE,
    take: PUB_PAGE_SIZE,
    select: {
      pmid: true,
      title: true,
      journal: true,
      year: true,
      citationCount: true,
      translationalStage: true,
      translationalStageConfidence: true,
      doi: true,
      pubmedUrl: true,
      authors: {
        where: { isConfirmed: true, cwid: { not: null } },
        select: { cwid: true, isFirst: true, isLast: true, position: true },
        orderBy: { position: "asc" },
      },
    },
  });

  const cwids = Array.from(
    new Set(pubs.flatMap((p) => p.authors.map((a) => a.cwid!))),
  );
  type Sl = {
    cwid: string;
    preferredName: string;
    slug: string;
    roleCategory: string | null;
    hasHeadshot: boolean | null;
  };
  const scholars =
    cwids.length > 0
      ? ((await prisma.scholar.findMany({
          where: { cwid: { in: cwids }, deletedAt: null },
          select: {
            cwid: true,
            preferredName: true,
            slug: true,
            roleCategory: true,
            hasHeadshot: true,
          },
        })) as Sl[])
      : [];
  const scholarMap = new Map(scholars.map((s) => [s.cwid, s]));

  const hits: DeptPublicationCard[] = pubs.map((p) => ({
    pmid: p.pmid,
    title: p.title,
    journal: p.journal,
    year: p.year,
    citationCount: p.citationCount,
    doi: p.doi,
    pubmedUrl: p.pubmedUrl,
    ...(includeStage && displayStage(p.translationalStage, p.translationalStageConfidence)
      ? { translationalStage: displayStage(p.translationalStage, p.translationalStageConfidence)! }
      : {}),
    authors: p.authors
      .map((a) => {
        const s = scholarMap.get(a.cwid!);
        // #356 — drop the chip of a co-author who hid this publication.
        if (!s || isAuthorHidden(suppressions, p.pmid, a.cwid!)) return null;
        return {
          name: s.preferredName,
          cwid: s.cwid,
          slug: s.slug,
          identityImageEndpoint: headshotUrl(s.cwid, s.hasHeadshot),
          isFirst: a.isFirst,
          isLast: a.isLast,
          roleCategory: s.roleCategory,
        } satisfies AuthorChip;
      })
      .filter((x): x is NonNullable<typeof x> => x !== null),
  }));

  return { hits, total, page, pageSize: PUB_PAGE_SIZE };
}

/**
 * Cached: keyed by page+sort. The page-0/newest key doubles as the always-loaded
 * publications COUNT used for the header stat, tab label and Spotlight view-all
 * link, so that count call serves warm after first render.
 */
export function getCenterPublicationsList(
  centerCode: string,
  opts: PubListOpts = {},
): Promise<DeptListPubResult> {
  const page = Math.max(0, opts.page ?? 0);
  const sort: PubSort = opts.sort ?? "newest";
  const area = opts.area ?? null;
  const stage = opts.stage ?? null;
  return cachedRead(`center:pubs:${centerCode}:${page}:${sort}:${area ?? "-"}:${stage ?? "-"}`, () =>
    getCenterPublicationsListUncached(centerCode, { page, sort, area, stage }),
  );
}

/**
 * The number of publications a set of center members makes visible — exactly
 * `publication.count({ where: unitPublicationWhere({ membership: { cwid: { in:
 * memberCwids } }, darkPmids }) })`, the Publications tab's `total` with no
 * area filter, computed without touching `publication`:
 *   - "has a confirmed member author" is a DISTINCT pmid over confirmed
 *     `publication_author` rows of those cwids. Every such pmid IS a
 *     publication (`publication_author.pmid` is an FK to it, ON DELETE
 *     CASCADE), so no join is needed;
 *   - `darkPmids` are removed exactly as the tab's `pmid NOT IN` removes them.
 *
 * The Prisma form scans all of `publication` with a correlated EXISTS per
 * row (~0.6s for a 300-member center); this reads only the members' rows off
 * `publication_author(cwid, is_confirmed)`. KEEP IN STEP with
 * `unitPublicationWhere`. Exported for tests.
 */
export async function countUnitPublicationsForCwids(
  memberCwids: string[],
  darkPmids: string[],
): Promise<number> {
  if (memberCwids.length === 0) return 0;
  const notDark =
    darkPmids.length > 0
      ? Prisma.sql`AND pa.pmid NOT IN (${Prisma.join(darkPmids)})`
      : Prisma.empty;
  const rows = (await prisma.$queryRaw(
    Prisma.sql`SELECT COUNT(DISTINCT pa.pmid) AS n
                 FROM publication_author pa
                WHERE pa.is_confirmed = 1
                  AND pa.cwid IN (${Prisma.join(memberCwids)})
                  ${notDark}`,
  )) as Array<{ n: number | bigint }> | undefined;
  return Number(rows?.[0]?.n ?? 0);
}

async function getCenterPublicationCountUncached(centerCode: string): Promise<number> {
  const memberCwids = await loadActiveCenterMemberCwids(centerCode);
  if (memberCwids.length === 0) return 0;
  const suppressions = await loadAllPublicationSuppressions(prisma);
  const unitDarkPmids = await resolveUnitDarkPmids(
    suppressions,
    { cwid: { in: memberCwids } },
    prisma,
  );
  return countUnitPublicationsForCwids(memberCwids, unitDarkPmids);
}

/**
 * The center's visible-publication count — the hero stat, the Publications
 * tab label and Spotlight's "view all" — without loading a page of cards.
 * Always equal to `getCenterPublicationsList(code, {}).total`. Cached under
 * the `center:` prefix, so `reflectUnitChange`'s `bust("center:")` clears it
 * with the list.
 */
export function getCenterPublicationCount(centerCode: string): Promise<number> {
  return cachedRead(`center:pubcount:${centerCode}`, () =>
    getCenterPublicationCountUncached(centerCode),
  );
}

const CENTER_GRANT_PAGE_SIZE = 20;

/**
 * Center Grants tab (Unit Page v2). §16 (#52, f978bbe8) dropped the tab when
 * Spotlight replaced the highlights rows; #556 re-enabled dept/division and left
 * center parity to #481(b); reinstated here with #2066 project grouping and
 * #160/#481(b) suppression. This mirrors `getDivisionGrantsListUncached` over the center's active
 * member set: active (endDate >= now), non-RePORTER grants held by current
 * members, ONE card per funding project, #160/#481(b) suppression applied
 * inside `loadUnitGrantProjects`. These are grants held by members, not awards
 * the center administers.
 */
async function getCenterGrantsListUncached(
  centerCode: string,
  opts: { page?: number; sort?: GrantSort } = {},
): Promise<DeptListGrantResult> {
  const page = Math.max(0, opts.page ?? 0);
  const sort: GrantSort = opts.sort ?? "most_recent";
  const memberCwids = await loadActiveCenterMemberCwids(centerCode);
  if (memberCwids.length === 0) {
    return { hits: [], total: 0, page, pageSize: CENTER_GRANT_PAGE_SIZE };
  }
  const sortedGroups = await loadUnitGrantProjects(centerGrantWhere(memberCwids), sort);
  const total = sortedGroups.length;
  if (total === 0) {
    return { hits: [], total: 0, page, pageSize: CENTER_GRANT_PAGE_SIZE };
  }
  const hits = await buildUnitGrantCards(
    sortedGroups.slice(
      page * CENTER_GRANT_PAGE_SIZE,
      (page + 1) * CENTER_GRANT_PAGE_SIZE,
    ),
  );
  return { hits, total, page, pageSize: CENTER_GRANT_PAGE_SIZE };
}

/**
 * Cached: keyed by page+sort. The page-0/most_recent key doubles as the
 * always-loaded Grants tab count. `reflectUnitChange` busts the `center:`
 * prefix on center edits.
 */
export function getCenterGrantsList(
  centerCode: string,
  opts: { page?: number; sort?: GrantSort } = {},
): Promise<DeptListGrantResult> {
  const page = Math.max(0, opts.page ?? 0);
  const sort: GrantSort = opts.sort ?? "most_recent";
  return cachedRead(`center:grants:${centerCode}:${page}:${sort}`, () =>
    getCenterGrantsListUncached(centerCode, { page, sort }),
  );
}

/** The center's active-grant member filter — shared by the list and the count. */
function centerGrantWhere(memberCwids: string[]) {
  return {
    cwid: { in: memberCwids },
    endDate: { gte: new Date() },
    source: { not: "RePORTER" }, // exclude individual RePORTER history
  };
}

/**
 * The Grants tab count — `getCenterGrantsList(code, {}).total` — without
 * building a page of grant cards (`buildUnitGrantCards` is 3 more queries).
 * Cached under the `center:` prefix with the list.
 */
export function getCenterGrantCount(centerCode: string): Promise<number> {
  return cachedRead(`center:grantcount:${centerCode}`, async () => {
    const memberCwids = await loadActiveCenterMemberCwids(centerCode);
    if (memberCwids.length === 0) return 0;
    const groups = await loadUnitGrantProjects(centerGrantWhere(memberCwids), "most_recent");
    return groups.length;
  });
}

/**
 * Top research areas computed from the center's member-authored work.
 * Returns up to 3 topic chips ranked by distinct PMID count.
 */
async function getCenterTopResearchAreasUncached(
  centerCode: string,
): Promise<DepartmentTopicArea[]> {
  const memberCwids = await loadActiveCenterMemberCwids(centerCode);
  if (memberCwids.length === 0) return [];

  type CountRow = {
    parent_topic_id: string;
    pub_count: number | bigint;
  };
  const countRows = ((await prisma.$queryRawUnsafe(
    `SELECT pt.parent_topic_id, COUNT(DISTINCT pt.pmid) AS pub_count
       FROM publication_topic pt
      WHERE pt.cwid IN (${memberCwids.map((c) => `'${c.replace(/'/g, "''")}'`).join(",")})
      GROUP BY pt.parent_topic_id
      ORDER BY pub_count DESC
      LIMIT 3`,
  )) as CountRow[]) ?? [];
  if (countRows.length === 0) return [];

  const topics = await prisma.topic.findMany({
    where: { id: { in: countRows.map((r) => r.parent_topic_id) } },
    select: { id: true, label: true },
  });
  const topicById = new Map(topics.map((t) => [t.id, t]));

  return countRows
    .map((r) => {
      const t = topicById.get(r.parent_topic_id);
      if (!t) return null;
      return {
        topicId: t.id,
        topicLabel: t.label,
        topicSlug: t.id,
        pubCount: Number(r.pub_count),
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
}

/** Cached: top research areas — viewer-independent topic rollup over the roster. */
export function getCenterTopResearchAreas(
  centerCode: string,
): Promise<DepartmentTopicArea[]> {
  return cachedRead(`center:topareas:${centerCode}`, () =>
    getCenterTopResearchAreasUncached(centerCode),
  );
}

/** ED names for non-Scholar cwids, keyed lowercase; `{}` on any ED failure. */
async function directoryPeopleSafe(cwids: string[]): Promise<Map<string, DirectoryPerson>> {
  if (cwids.length === 0) return new Map();
  try {
    const people = await fetchDirectoryPeopleByCwid(cwids);
    return new Map(people.map((p) => [p.cwid.toLowerCase(), p]));
  } catch (err) {
    console.warn("center leadership: ED lookup failed", err);
    return new Map();
  }
}
