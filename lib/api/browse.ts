/**
 * Browse-hub data assembly.
 *
 * Exports:
 *   - getDepartmentsList():   one BrowseDepartment per dept, with category,
 *                             division chip-row, and top topic chips.
 *   - getCentersList():       one BrowseCenter per row in `center`.
 *   - getCoresList():         one BrowseCore per publicly-visible row in
 *                             `core` (cores-as-org-units P4). Gated on
 *                             isCorePagesEnabled() AND Core.visible — NOT on
 *                             confirmed-publication-count (that's /cores'
 *                             stricter, evidence-surface gate; a browse
 *                             listing is a directory, per
 *                             core-as-org-unit-plan.md P4).
 *   - getAZBuckets():         A-Z directory buckets, capped at 10 names per
 *                             letter. Consumed by /search empty-People state
 *                             (relocated from /browse per docs/browse-vs-search.md).
 *   - getBrowseData():        composite for /browse — runs departments,
 *                             centers, and cores in parallel.
 *
 * All callers are Server Components / ISR pages. Public-data only — no auth.
 */
import { prisma } from "@/lib/db";
import {
  CENTER_ENTITY_TYPE,
  DIRECTOR_ROLE_KEY,
  DEPARTMENT_CHAIR_ROLE_KEY,
  DEPARTMENT_DIRECTOR_ROLE_KEY,
  departmentLeaderRoleKey,
} from "@/lib/org-unit-roles";
import { countActiveCenterMembersByCode } from "@/lib/api/center-member-count";
import { isPubliclyDisplayed } from "@/lib/eligibility";
import { visibleInstitutionName } from "@/lib/institutions";
import { isCorePagesEnabled } from "@/lib/profile/cores-flags";
import { EXTERNAL_LEADERS } from "@/lib/external-leaders";
import { loadExternalMembersByCuid } from "@/lib/api/external-members";
import { isCornellDirectoryMembersEnabled } from "@/lib/edit/cornell-directory-flag";
import type {
  DepartmentCategory,
} from "@/lib/department-categories";
import { PUBLIC_DEPARTMENT_WHERE } from "@/lib/non-academic-units";

export type BrowseDepartmentDivisionChip = {
  code: string;
  name: string;
  slug: string;
};

export type BrowseDepartmentTopicChip = {
  topicId: string;
  topicLabel: string;
  topicSlug: string;
};

export type BrowseDepartment = {
  code: string;
  name: string;
  officialName: string | null;
  compactName: string | null;
  slug: string;
  category: DepartmentCategory;
  scholarCount: number;
  chairName: string | null;
  chairSlug: string | null;
  /** "Chair" or "Director" (or a steward-renamed label), vocabulary-resolved.
   *  Null exactly when `chairName` is null. */
  chairLabel: string | null;
  divisions: BrowseDepartmentDivisionChip[];
  topResearchAreas: BrowseDepartmentTopicChip[];
};

export type BrowseCenter = {
  code: string;
  name: string;
  slug: string;
  description: string | null;
  directorName: string | null;
  directorSlug: string | null;
  scholarCount: number;
  sortOrder: number;
};

export type BrowseCore = {
  id: string;
  name: string;
  facility: string | null;
  description: string | null;
};

export type AZScholar = {
  /** "{Last}, {First}" — last token of preferredName treated as surname. */
  name: string;
  slug: string;
  department: string;
  /** `visibleInstitutionName` of the primary org — null for WCMC / unset, so
   *  only a non-WCMC scholar gets the " · <institution>" suffix. */
  institution: string | null;
};

export type AZBucket = {
  letter: string;
  count: number;
  scholars: AZScholar[];
};

export type BrowseData = {
  departments: BrowseDepartment[];
  centers: BrowseCenter[];
  cores: BrowseCore[];
};

type DeptRow = {
  code: string;
  name: string;
  officialName: string | null;
  compactName: string | null;
  slug: string;
  category: string;
  scholarCount: number;
};

type ChairRow = {
  cwid: string;
  preferredName: string;
  slug: string;
};

type ScholarAZRow = {
  preferredName: string;
  slug: string;
  primaryDepartment: string | null;
  roleCategory: string | null;
  primaryOrgCode?: string | null;
};

const TOPIC_CHIP_LIMIT = 2;

export async function getDepartmentsList(): Promise<BrowseDepartment[]> {
  const depts = (await prisma.department.findMany({
    where: PUBLIC_DEPARTMENT_WHERE,
    orderBy: { name: "asc" },
    select: {
      code: true,
      name: true,
      officialName: true,
      compactName: true,
      slug: true,
      category: true,
      scholarCount: true,
    },
  })) as DeptRow[];

  // --- Chairs ---
  // #2542 contract A — chair/director comes from `OrgUnitRoleAssignment`
  // only; `Department.chairCwid` no longer exists as a read source. NOTE:
  // unlike `departments.ts` (the department PAGE), this list does NOT merge
  // `field_override` — it never has (pre-existing; out of scope for this
  // repoint) — so a curator's `leaderCwid` override is reflected on the
  // department's own page but not yet on this browse card.
  const roleRows = await prisma.orgUnitRole.findMany({
    where: {
      entityType: "department",
      key: { in: [DEPARTMENT_CHAIR_ROLE_KEY, DEPARTMENT_DIRECTOR_ROLE_KEY] },
    },
    select: { key: true, label: true },
  });
  const roleLabelByKey = new Map(roleRows.map((r) => [r.key, r.label]));

  const assignments = await prisma.orgUnitRoleAssignment.findMany({
    where: {
      entityType: "department",
      entityId: { in: depts.map((d) => d.code) },
      roleKey: { in: [DEPARTMENT_CHAIR_ROLE_KEY, DEPARTMENT_DIRECTOR_ROLE_KEY] },
    },
    select: { entityId: true, cwid: true },
    orderBy: { sortOrder: "asc" },
  });
  const assignedChair = new Map<string, string>();
  for (const a of assignments) {
    if (!assignedChair.has(a.entityId)) assignedChair.set(a.entityId, a.cwid);
  }
  const chairCwidOf = (d: DeptRow): string | null => assignedChair.get(d.code) ?? null;

  const chairCwids = depts
    .map(chairCwidOf)
    .filter((c): c is string => c !== null);
  const chairs: ChairRow[] =
    chairCwids.length > 0
      ? ((await prisma.scholar.findMany({
          where: { cwid: { in: chairCwids } },
          select: { cwid: true, preferredName: true, slug: true },
        })) as ChairRow[])
      : [];
  const chairMap = new Map(chairs.map((c) => [c.cwid, c]));

  // --- Divisions per dept ---
  const divisions = await prisma.division.findMany({
    where: { deptCode: { in: depts.map((d) => d.code) } },
    select: { code: true, deptCode: true, name: true, slug: true },
    orderBy: { name: "asc" },
  });
  const divsByDept = new Map<string, BrowseDepartmentDivisionChip[]>();
  for (const d of divisions) {
    const list = divsByDept.get(d.deptCode) ?? [];
    list.push({ code: d.code, name: d.name, slug: d.slug });
    divsByDept.set(d.deptCode, list);
  }

  // --- Top research areas per dept ---
  // For each dept, find the top N parent topics by distinct PMID count among
  // dept-affiliated scholars. One raw query for all depts at once.
  type TopicRow = {
    dept_code: string;
    parent_topic_id: string;
    pub_count: number | bigint;
    rk: number | bigint;
  };
  const topicRows =
    depts.length === 0
      ? ([] as TopicRow[])
      : ((await prisma.$queryRawUnsafe(
          `SELECT * FROM (
             SELECT s.dept_code AS dept_code,
                    pt.parent_topic_id AS parent_topic_id,
                    COUNT(DISTINCT pt.pmid) AS pub_count,
                    ROW_NUMBER() OVER (
                      PARTITION BY s.dept_code
                      ORDER BY COUNT(DISTINCT pt.pmid) DESC
                    ) AS rk
               FROM publication_topic pt
               JOIN scholar s ON s.cwid = pt.cwid
              WHERE s.deleted_at IS NULL AND s.status = 'active'
                AND s.dept_code IS NOT NULL
              GROUP BY s.dept_code, pt.parent_topic_id
           ) ranked
           WHERE rk <= ${TOPIC_CHIP_LIMIT}`,
        )) as TopicRow[]);

  const topicIds = Array.from(
    new Set(topicRows.map((r) => r.parent_topic_id)),
  );
  const topicById =
    topicIds.length === 0
      ? new Map<string, { id: string; label: string }>()
      : new Map(
          (
            await prisma.topic.findMany({
              where: { id: { in: topicIds } },
              select: { id: true, label: true },
            })
          ).map((t) => [t.id, t]),
        );

  const topicsByDept = new Map<string, BrowseDepartmentTopicChip[]>();
  for (const r of topicRows) {
    const t = topicById.get(r.parent_topic_id);
    if (!t) continue;
    const list = topicsByDept.get(r.dept_code) ?? [];
    list.push({ topicId: t.id, topicLabel: t.label, topicSlug: t.id });
    topicsByDept.set(r.dept_code, list);
  }

  return depts.map<BrowseDepartment>((d) => {
    const cat = (d.category as DepartmentCategory) ?? "clinical";
    const chairCwid = chairCwidOf(d);
    return {
      code: d.code,
      name: d.name,
      officialName: d.officialName,
      compactName: d.compactName,
      slug: d.slug,
      category: cat,
      scholarCount: d.scholarCount,
      chairName: chairCwid
        ? // External leader (not a WCM scholar, e.g. Joel Stein / Rehab Med):
          // the scholar lookup misses, so fall back to the curated name so the
          // chair still shows on browse. Rendered as plain text (no link), so
          // no slug is needed — chairSlug stays null below. #991 — gate the
          // fallback on the external leader's cwid MATCHING the current chairCwid
          // (mirroring departments.ts), so a stale EXTERNAL_LEADERS entry can't
          // surface the wrong name if the chair changes to another unresolved cwid.
          (chairMap.get(chairCwid)?.preferredName ??
          (EXTERNAL_LEADERS[d.code]?.cwid === chairCwid
            ? (EXTERNAL_LEADERS[d.code]?.name ?? null)
            : null))
        : null,
      chairSlug: chairCwid
        ? (chairMap.get(chairCwid)?.slug ?? null)
        : null,
      chairLabel: chairCwid
        ? (roleLabelByKey.get(departmentLeaderRoleKey(cat)) ??
          (cat === "administrative" ? "Director" : "Chair"))
        : null,
      // Administrative cards are lean: no division chips, no topic chips.
      divisions: cat === "administrative" ? [] : (divsByDept.get(d.code) ?? []),
      topResearchAreas:
        cat === "administrative" ? [] : (topicsByDept.get(d.code) ?? []),
    };
  });
}

export async function getCentersList(): Promise<BrowseCenter[]> {
  const centers = await prisma.center.findMany({
    // Browse lists centers alphabetically by name (comms 2026-06-12); sortOrder
    // is retained on the row for other surfaces but no longer drives browse.
    orderBy: { name: "asc" },
    select: {
      code: true,
      name: true,
      slug: true,
      description: true,
      // NB: `scholarCount` is deliberately NOT selected — the column is never
      // maintained for centers. Counted live below.
      sortOrder: true,
    },
  });
  if (centers.length === 0) return [];

  // #2202 — `publicOnly` applies the #536 carve, so the "N members" on a browse
  // card equals the hero stat and roster total on the center page it links to.
  const centerCounts = await countActiveCenterMembersByCode(
    prisma,
    centers.map((c) => c.code),
    { publicOnly: true },
  );

  // #2542 contract A — the director is an `OrgUnitRoleAssignment` row only;
  // `Center.directorCwid` no longer exists as a read source. ONE batched
  // query for the whole list rather than one per center: the assignment is
  // polymorphic on (entityType, entityId) with no FK to `center`, so it cannot
  // be nested on the `findMany` above. Ordered by `sortOrder` so the first row
  // seen per center wins, matching the old `take: 1`.
  const assignments = await prisma.orgUnitRoleAssignment.findMany({
    where: {
      entityType: CENTER_ENTITY_TYPE,
      entityId: { in: centers.map((c) => c.code) },
      roleKey: DIRECTOR_ROLE_KEY,
    },
    select: { entityId: true, cwid: true },
    orderBy: { sortOrder: "asc" },
  });
  const assignedDirector = new Map<string, string>();
  for (const a of assignments) {
    if (!assignedDirector.has(a.entityId)) assignedDirector.set(a.entityId, a.cwid);
  }

  const directorCwidOf = (c: (typeof centers)[number]): string | null =>
    assignedDirector.get(c.code) ?? null;
  const directorCwids = centers
    .map(directorCwidOf)
    .filter((c): c is string => c !== null);
  const directors =
    directorCwids.length === 0
      ? ([] as ChairRow[])
      : ((await prisma.scholar.findMany({
          where: { cwid: { in: directorCwids }, campus: "wcm" },
          select: { cwid: true, preferredName: true, slug: true },
        })) as ChairRow[]);
  const directorMap = new Map(directors.map((d) => [d.cwid, d]));
  // A Cornell director is stored under a NetID: named from `ExternalMember`,
  // with no slug because there is no public profile to link.
  const cornellDirectors = isCornellDirectoryMembersEnabled()
    ? await loadExternalMembersByCuid(directorCwids.filter((c) => !directorMap.has(c)))
    : null;

  return centers.map((c) => ({
    code: c.code,
    name: c.name,
    slug: c.slug,
    description: c.description,
    directorName: directorCwidOf(c)
      ? (directorMap.get(directorCwidOf(c)!)?.preferredName ??
        cornellDirectors?.get(directorCwidOf(c)!)?.displayName ??
        null)
      : null,
    directorSlug: directorCwidOf(c)
      ? (directorMap.get(directorCwidOf(c)!)?.slug ?? null)
      : null,
    scholarCount: centerCounts.get(c.code) ?? 0,
    sortOrder: c.sortOrder,
  }));
}

/**
 * Cores-as-org-units P4 (core-as-org-unit-plan.md). Publicly-visible cores for
 * the /browse peer section, gated on isCorePagesEnabled() AND Core.visible —
 * deliberately NOT also filtered to hasConfirmedPublications like /cores'
 * index: a browse listing is a directory, not an evidence surface, and
 * getCorePage already renders a working (if empty) page for a zero-pub core.
 * Off (flag disabled) returns [] so BrowsePage never needs its own flag check.
 */
export async function getCoresList(): Promise<BrowseCore[]> {
  if (!isCorePagesEnabled()) return [];
  return prisma.core.findMany({
    where: { visible: true },
    orderBy: { name: "asc" },
    select: { id: true, name: true, facility: true, description: true },
  });
}

export async function getAZBuckets(): Promise<AZBucket[]> {
  const scholars = (await prisma.scholar.findMany({
    where: { deletedAt: null, status: "active" },
    select: {
      preferredName: true,
      slug: true,
      primaryDepartment: true,
      roleCategory: true,
      primaryOrgCode: true,
    },
    orderBy: { preferredName: "asc" },
  })) as ScholarAZRow[];

  const bucketMap = new Map<string, AZScholar[]>();
  for (const s of scholars) {
    // #536 — hidden identity classes (doctoral students) are not listed in the
    // public A-Z directory. Fail-open: unknown/null role still appears.
    if (!isPubliclyDisplayed(s.roleCategory)) continue;
    const tokens = s.preferredName.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    const lastName = tokens[tokens.length - 1];
    const givenName = tokens.slice(0, -1).join(" ");
    const letter = lastName.charAt(0).toUpperCase();
    if (!letter || letter < "A" || letter > "Z") continue;
    if (!bucketMap.has(letter)) bucketMap.set(letter, []);
    bucketMap.get(letter)!.push({
      name: givenName ? `${lastName}, ${givenName}` : lastName,
      slug: s.slug,
      department: s.primaryDepartment ?? "",
      institution: visibleInstitutionName(s.primaryOrgCode),
    });
  }

  return Array.from(bucketMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([letter, all]) => {
      const sorted = all.slice().sort((a, b) => a.name.localeCompare(b.name));
      return {
        letter,
        count: all.length,
        scholars: sorted.slice(0, 10),
      };
    });
}

export async function getBrowseData(): Promise<BrowseData> {
  const [departments, centers, cores] = await Promise.all([
    getDepartmentsList(),
    getCentersList(),
    getCoresList(),
  ]);
  return { departments, centers, cores };
}
