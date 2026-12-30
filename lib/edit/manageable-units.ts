/**
 * "Units you manage" — enumerate the org units an actor may curate (#753).
 *
 * The unit-curation editor pages (`/edit/{department,division,center}/[code]`,
 * #540) shipped without an entry point: the only way in was a deep link with a
 * known code. This module is the listing behind the new entry points — the
 * summary card on the `/edit` Home panel and the `/edit/units` index.
 *
 * What it lists are the actor's **direct** `unit_admin` grants, resolved to a
 * name + edit href and grouped by kind. It deliberately does NOT flatten the
 * dept→division cascade (Amendment 1 § A1.2): a department Owner manages "the
 * Department of Medicine" as one entry, then reaches its divisions from that
 * page's sibling rail — listing every child division here would bury the signal.
 * The cascade still governs page-level authorization (`lib/edit/authz.ts`); it
 * just isn't how this navigation enumerates.
 *
 * A grant whose unit row no longer exists (retired and pruned) is dropped from
 * the listing — the link would only 404/403. Superusers are not enumerated here
 * (they would match every unit); the index page gives them a finder instead
 * (`loadAllUnitsForFinder`).
 *
 * Server-only by construction (reads Prisma) but with no `server-only` import,
 * so the unit tests can load it with a fake client — matching the convention in
 * `administrators.ts` / `impersonation-display.ts`.
 */
import { STUDENT_PROGRAM_DEPT_NAMES } from "@/lib/non-academic-units";
import type { PrismaClient } from "@/lib/generated/prisma/client";
import { countActiveCenterMembersByCode } from "@/lib/api/center-member-count";
import { EXTERNAL_LEADERS } from "@/lib/external-leaders";
import { isCornellDirectoryMembersEnabled } from "@/lib/edit/cornell-directory-flag";
// Type-and-const only, and `lib/center-roles.ts` is import-free — this module
// reaches the client bundle, so nothing here may pull in `@/lib/db`.
import {
  CENTER_ENTITY_TYPE,
  DIRECTOR_ROLE_KEY,
  DEPARTMENT_CHAIR_ROLE_KEY,
  DEPARTMENT_DIRECTOR_ROLE_KEY,
  DIVISION_CHIEF_ROLE_KEY,
} from "@/lib/org-unit-roles";
import { compactUnitName, officialUnitName } from "@/lib/org-unit-names";
import {
  CORNELL_COLLEGES,
  GRANTABLE_COLLEGES,
  HOME_INSTITUTION_CODE,
  INSTITUTIONS,
  institutionDisplayName,
} from "@/lib/institutions";

/** The org-unit `EntityType`s a `unit_admin` grant can target. `institution`
 *  is an ED primary-organization code (lib/institutions.ts) with no unit page
 *  of its own — its entry links to the scope-filtered Profiles roster. */
export type ManageableUnitKind =
  | "department"
  | "division"
  | "center"
  | "core"
  | "institution"
  /** A Cornell college (`CORNELL_COLLEGES`): grant-only, like an institution. */
  | "college";

/** The kinds that have a unit ROW (and a public/edit page) — everything the
 *  directory/finder enumerates. Institutions are grant-only and never listed. */
export type UnitPageKind = Exclude<ManageableUnitKind, "institution" | "college">;

/** The two `UnitRole`s a grant carries. */
export type ManageableUnitRole = "owner" | "curator";

/** One unit the actor may curate, resolved for display + linking. */
export type ManageableUnit = {
  kind: ManageableUnitKind;
  code: string;
  name: string;
  role: ManageableUnitRole;
  /** The unit's editor route, e.g. `/edit/division/N1234`. */
  href: string;
  /** An educational program or one of its programs (`unitKindLabel`). */
  educational?: boolean;
};

/** The actor's directly-granted units, grouped by kind (each group name-sorted). */
export type ManageableUnits = {
  departments: ManageableUnit[];
  divisions: ManageableUnit[];
  centers: ManageableUnit[];
  cores: ManageableUnit[];
  institutions: ManageableUnit[];
  /** Cornell colleges. NOT in `total`: a college grant opens only its own
   *  people's pages, never the WCM-wide ones a unit grant opens (Reports,
   *  Matcha). Each gate that should open for it reads `colleges` itself. */
  colleges: ManageableUnit[];
  /** Total across the WCM groups (not colleges) — drives the "self-hide when zero" gate. */
  total: number;
};

/** One entry in the superuser unit finder — every unit, name-sorted. */
export type UnitFinderEntry = {
  kind: UnitPageKind;
  code: string;
  name: string;
  href: string;
};

/** The narrow Prisma surface these helpers read — a `db.read` client satisfies it. */
export type ManageableUnitsClient = Pick<
  PrismaClient,
  "unitAdmin" | "department" | "division" | "center" | "core"
>;

function isManageableKind(value: string): value is ManageableUnitKind {
  return (
    value === "department" ||
    value === "division" ||
    value === "center" ||
    value === "core" ||
    value === "institution" ||
    value === "college"
  );
}

/** The unit's editor route. `code` is URL-encoded — LDAP N-codes are safe, but
 *  synthetic center codes are minted and should never break the path. An
 *  institution's page holds its Access list and a link into the Profiles
 *  roster, where its administrator works. */
export function unitEditHref(kind: ManageableUnitKind, code: string): string {
  return `/edit/${kind}/${encodeURIComponent(code)}`;
}

const KIND_LABEL: Record<ManageableUnitKind, string> = {
  department: "Department",
  division: "Division",
  center: "Center",
  core: "Core",
  institution: "Institution",
  college: "College",
};

/** Display label for a unit kind ("Department" | "Division" | "Center").
 *  `educational`: a student program unit (lib/non-academic-units.ts) is an
 *  educational program, not an academic department, and its sub-units are
 *  programs, not divisions. */
export function unitKindLabel(kind: ManageableUnitKind, educational = false): string {
  if (educational && kind === "department") return "Educational program";
  if (educational && kind === "division") return "Program";
  return KIND_LABEL[kind];
}

function byName(a: { name: string }, b: { name: string }): number {
  return a.name.localeCompare(b.name);
}

/**
 * Load the units `cwid` may curate from their direct `unit_admin` grants
 * (plus every core when `opts.allCores`: a Cores director).
 *
 * Dedupes a unit granted twice to the same person (keeps the higher role —
 * owner subsumes curator), resolves each unit's name in one batched query per
 * kind, drops grants whose unit row is gone, and returns the three groups
 * name-sorted. Returns all-empty (`total: 0`) for an actor with no grants —
 * the callers self-hide on that.
 */
export async function loadManageableUnits(
  cwid: string,
  db: ManageableUnitsClient,
  opts?: {
    /** A Cores director (`EditSession.isCoreDirector`) owns every core: list
     *  each catalog core as an Owner entry, whatever their own grants say. */
    allCores?: boolean;
  },
): Promise<ManageableUnits> {
  const [grants, directorCores] = await Promise.all([
    db.unitAdmin.findMany({
      where: { cwid },
      select: { entityType: true, entityId: true, role: true },
    }),
    opts?.allCores ? db.core.findMany({ select: { id: true } }) : Promise.resolve([]),
  ]);

  // Dedupe (kind, code) → highest role. owner wins over curator.
  const best = new Map<
    string,
    { kind: ManageableUnitKind; code: string; role: ManageableUnitRole }
  >();
  for (const g of grants) {
    if (!isManageableKind(g.entityType)) continue;
    const key = `${g.entityType}:${g.entityId}`;
    const existing = best.get(key);
    if (!existing || (existing.role === "curator" && g.role === "owner")) {
      best.set(key, { kind: g.entityType, code: g.entityId, role: g.role });
    }
  }
  for (const c of directorCores) {
    best.set(`core:${c.id}`, { kind: "core", code: c.id, role: "owner" });
  }
  if (best.size === 0) {
    return {
      departments: [],
      divisions: [],
      centers: [],
      cores: [],
      institutions: [],
      colleges: [],
      total: 0,
    };
  }

  // Collect codes per kind for one batched name lookup each.
  const codes: Record<ManageableUnitKind, string[]> = {
    department: [],
    division: [],
    center: [],
    core: [],
    institution: [],
    college: [],
  };
  for (const u of best.values()) codes[u.kind].push(u.code);

  const [deptRows, divRows, ctrRows, coreRows] = await Promise.all([
    codes.department.length
      ? db.department.findMany({
          where: { code: { in: codes.department } },
          select: { code: true, name: true },
        })
      : Promise.resolve([]),
    codes.division.length
      ? db.division.findMany({
          where: { code: { in: codes.division } },
          select: { code: true, name: true, department: { select: { name: true } } },
        })
      : Promise.resolve([]),
    codes.center.length
      ? db.center.findMany({
          where: { code: { in: codes.center } },
          select: { code: true, name: true },
        })
      : Promise.resolve([]),
    codes.core.length
      ? db.core.findMany({
          where: { id: { in: codes.core } },
          select: { id: true, name: true },
        })
      : Promise.resolve([]),
  ]);

  const names: Record<ManageableUnitKind, Map<string, string>> = {
    department: new Map(deptRows.map((r) => [r.code, r.name])),
    division: new Map(divRows.map((r) => [r.code, r.name])),
    center: new Map(ctrRows.map((r) => [r.code, r.name])),
    core: new Map(coreRows.map((r) => [r.id, r.name])),
    // No table — the static catalog names it; an unmapped code is dropped like
    // a pruned unit row.
    institution: new Map(Object.entries(INSTITUTIONS)),
    // Grantable colleges only (SC Johnson once, never GM/AEM/SHA or an office).
    college: new Map(GRANTABLE_COLLEGES.map((c) => [c, CORNELL_COLLEGES[c]])),
  };

  const groups: Record<ManageableUnitKind, ManageableUnit[]> = {
    department: [],
    division: [],
    center: [],
    core: [],
    institution: [],
    college: [],
  };
  const educational = new Set([
    ...deptRows.filter((r) => STUDENT_PROGRAM_DEPT_NAMES.has(r.name)).map((r) => `department:${r.code}`),
    ...divRows
      .filter((r) => STUDENT_PROGRAM_DEPT_NAMES.has(r.department?.name ?? ""))
      .map((r) => `division:${r.code}`),
  ]);
  for (const u of best.values()) {
    const name = names[u.kind].get(u.code);
    if (name === undefined) continue; // grant points at a unit that no longer exists — skip
    groups[u.kind].push({
      kind: u.kind,
      code: u.code,
      name,
      role: u.role,
      href: unitEditHref(u.kind, u.code),
      ...(educational.has(`${u.kind}:${u.code}`) ? { educational: true } : {}),
    });
  }
  groups.department.sort(byName);
  groups.division.sort(byName);
  groups.center.sort(byName);
  groups.core.sort(byName);
  groups.institution.sort(byName);
  groups.college.sort(byName);

  return {
    departments: groups.department,
    divisions: groups.division,
    centers: groups.center,
    cores: groups.core,
    institutions: groups.institution,
    colleges: groups.college,
    total:
      groups.department.length +
      groups.division.length +
      groups.center.length +
      groups.core.length +
      groups.institution.length,
  };
}

/**
 * Every unit, name-sorted, for the superuser "jump to any unit" finder on the
 * `/edit/units` index. The org chart is bounded (departments + divisions +
 * centers number in the hundreds), so — like `DepartmentPicker` — the full set
 * loads once and filters in-memory. Only called for superusers.
 */
export async function loadAllUnitsForFinder(db: ManageableUnitsClient): Promise<UnitFinderEntry[]> {
  const [depts, divs, ctrs] = await Promise.all([
    db.department.findMany({ select: { code: true, name: true } }),
    db.division.findMany({ select: { code: true, name: true } }),
    db.center.findMany({ select: { code: true, name: true } }),
  ]);
  const entries: UnitFinderEntry[] = [
    ...depts.map((r) => ({
      kind: "department" as const,
      code: r.code,
      name: r.name,
      href: unitEditHref("department", r.code),
    })),
    ...divs.map((r) => ({
      kind: "division" as const,
      code: r.code,
      name: r.name,
      href: unitEditHref("division", r.code),
    })),
    ...ctrs.map((r) => ({
      kind: "center" as const,
      code: r.code,
      name: r.name,
      href: unitEditHref("center", r.code),
    })),
  ];
  return entries.sort(byName);
}

/**
 * One unit in the complete org-unit directory (#971) — the info-rich,
 * superuser/comms-steward-only listing of EVERY department, division, and
 * center on `/edit/units`. Far richer than `UnitFinderEntry` (which is just a
 * jump target): it carries the curated names, leadership, counts, provenance,
 * and curation-gap signals the directory surfaces and flags.
 *
 * Plain-serializable by construction (only strings / numbers / booleans / null
 * — no Date, no Prisma model instance) so it crosses the server→client boundary
 * into the `AllUnitsDirectory` client component without a server-action wrapper.
 */
export type UnitDirectoryEntry = {
  kind: UnitPageKind;
  code: string;
  /** Canonical `name` — the heading fallback when no official override exists. */
  name: string;
  /** Resolved full / official name (officialName ?? name). The row heading. */
  officialName: string;
  /** Resolved short / compact name (compactName ?? officialName ?? name). */
  compactName: string;
  description: string | null;
  slug: string;
  kindLabel: string;
  /** An educational program or one of its programs: listed in its own section. */
  educational?: boolean;
  /** Department-only browse bucket (clinical|basic|mixed|administrative); null otherwise. */
  category: string | null;
  /** Center-only presentation kind; null for departments + divisions. */
  centerType: "center" | "institute" | null;
  /** The `OrgUnitRoleAssignment.cwid` for the unit's leadership role — for reference even when unresolved. */
  leaderCwid: string | null;
  /**
   * The leader's display name, resolved from the external-leader overlay then
   * the scholar table. NULL when the unit has no leader, or has a leaderCwid
   * that resolves to neither — the null IS the curation-gap signal the UI flags
   * (we deliberately do NOT fall back to the bare cwid, which would mask it).
   */
  leaderName: string | null;
  /** `OrgUnitRoleAssignment.interim` for every kind (#2542 contract A — a
   *  `field_override(leaderInterim)` row can still override this for dept/div
   *  on read elsewhere, but this directory deliberately does not read overrides). */
  leaderInterim: boolean;
  scholarCount: number;
  source: string;
  /** Division-only parent department (via the `deptCode` FK); null otherwise. */
  parentDeptCode: string | null;
  parentDeptName: string | null;
  /** Center-only ordering hint; null for departments + divisions. */
  sortOrder: number | null;
  /** Retired = a live Suppression row (revokedAt IS NULL); there is no column. */
  retired: boolean;
  href: string;
};

/** A row of the `/edit/units` directory: a unit, or an institution
 *  (`institutionDirectoryEntries`), which has no unit table behind it. */
export type UnitDirectoryRow = Omit<UnitDirectoryEntry, "kind"> & {
  kind: UnitPageKind | "institution" | "college";
};

/**
 * Every institution as a directory row: the whole `INSTITUTIONS` catalog plus
 * the home institution, so one with no active scholars is still listed (it can
 * still be granted). An institution is an ED primary-organization code, not an
 * org unit: no description, leader or public page, so the row opens its
 * access page (`/edit/institution/<code>`), which links on to the Profiles
 * roster. `counts` is that roster's Institution facet (`inst:<code>` → count).
 */
export function institutionDirectoryEntries(
  counts: ReadonlyArray<{ value: string; count: number }>,
): UnitDirectoryRow[] {
  const countOf = new Map(counts.map((c) => [c.value, c.count]));
  return [HOME_INSTITUTION_CODE, ...Object.keys(INSTITUTIONS)]
    .map((code): UnitDirectoryRow => {
      const name = institutionDisplayName(code);
      return {
        kind: "institution",
        code,
        name,
        officialName: name,
        compactName: name,
        description: null,
        slug: code,
        kindLabel: unitKindLabel("institution"),
        category: null,
        centerType: null,
        leaderCwid: null,
        leaderName: null,
        leaderInterim: false,
        scholarCount: countOf.get(`inst:${code}`) ?? 0,
        source: "ED",
        parentDeptCode: null,
        parentDeptName: null,
        sortOrder: null,
        retired: false,
        // The home institution is not grantable, so it has no page of its own.
        href:
          code === HOME_INSTITUTION_CODE
            ? `/edit/profiles?unit=${encodeURIComponent(`inst:${code}`)}`
            : unitEditHref("institution", code),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Every grantable Cornell college as a directory row, opening its access page
 *  (`/edit/college/<code>`). `counts` is the Profiles roster's college facet
 *  (`college:<code>` → count, already folded). */
export function collegeDirectoryEntries(
  counts: ReadonlyArray<{ value: string; count: number }>,
): UnitDirectoryRow[] {
  const countOf = new Map(counts.map((c) => [c.value, c.count]));
  return GRANTABLE_COLLEGES.map(
    (code): UnitDirectoryRow => ({
      kind: "college",
      code,
      name: CORNELL_COLLEGES[code],
      officialName: CORNELL_COLLEGES[code],
      compactName: CORNELL_COLLEGES[code],
      description: null,
      slug: code,
      kindLabel: unitKindLabel("college"),
      category: null,
      centerType: null,
      leaderCwid: null,
      leaderName: null,
      leaderInterim: false,
      scholarCount: countOf.get(`college:${code}`) ?? 0,
      source: "Cornell",
      parentDeptCode: null,
      parentDeptName: null,
      sortOrder: null,
      retired: false,
      href: unitEditHref("college", code),
    }),
  ).sort((a, b) => a.name.localeCompare(b.name));
}

/** The narrow Prisma surface `loadAllUnitsDirectory` reads — `db.read` satisfies it. */
export type AllUnitsDirectoryClient = Pick<
  PrismaClient,
  | "department"
  | "division"
  | "center"
  | "core"
  | "suppression"
  | "scholar"
  | "externalMember"
  | "centerMembership"
  | "orgUnitRoleAssignment"
>;

/**
 * The complete org-unit directory (#971) — every department, division,
 * center, and (cores-as-org-units) core resolved to a display-rich
 * `UnitDirectoryEntry`, kind-then-name sorted, cores last.
 *
 * Bounded work: the org chart is ~50 units (≈30-40 depts + a few divisions +
 * ~8-11 centers + 14 cores), so this issues exactly six batched queries
 * regardless of size — four `findMany` (one per kind) in parallel, ONE
 * `suppression.findMany` for the retired set (not findFirst-per-unit), and
 * ONE `scholar.findMany` for every leader name at once (mirroring
 * `resolveScholarNames` in `lib/api/unit-edit-context.ts`).
 *
 * Field degradation (only columns present on this checkout are read):
 *   - Division has NO officialName/compactName/category/centerType/sortOrder
 *     columns → official = compact = name, category/centerType/sortOrder = null.
 *   - Center has NO parent-dept FK → parentDeptCode/parentDeptName always null.
 *   - Core has NO slug/category/centerType/sortOrder columns, and no single
 *     leader column — `CoreLeader` is a list (P1). `slug` degrades to the
 *     core id (its only stable identifier; unused by the rendering component
 *     today). `leaderCwid`/`leaderName` show the FIRST leader by `sortOrder`
 *     only — a co-led core's other leaders aren't represented in this
 *     single-leader-column shape (same acceptable-for-a-read-only-audit-view
 *     trade-off as dept/div leader overrides below). `scholarCount` is
 *     always 0 — cores have no roster concept. `retired` is always false —
 *     `Suppression` explicitly excludes `entityType="core"` by design
 *     (`core-as-org-unit-plan.md`).
 *   - No active/retired/deletedAt column on any unit → `retired` is derived from
 *     a Suppression row with revokedAt IS NULL.
 *
 * Leadership resolution: the external-leader overlay (`EXTERNAL_LEADERS`, keyed
 * by UNIT code) wins, then the scholar table, then null. Departments and
 * divisions carry their leader/interim qualifier in a per-unit `field_override`
 * row, which this directory deliberately does NOT read (that path is N queries).
 * So a PENDING dept/div leader override or interim flag won't show here — every
 * kind's leader/interim comes from `OrgUnitRoleAssignment` (#2542 contract A —
 * `Department.chairCwid` / `Division.chiefCwid` / `Center.directorCwid` /
 * `Center.leaderInterim` no longer exist as read sources), one batched sibling
 * query per kind (below), so the query count stays O(1) in unit count. Cores
 * skip the external-leader overlay entirely — that config is keyed by
 * dept/center unit code and a core never participates in it.
 *
 * Retired rows are hidden unless `opts.includeRetired` — the page passes
 * `session.isSuperuser`, so only superusers see retired units (comms stewards do
 * not), matching the retired gate in `unit-edit-context.ts`.
 */
export async function loadAllUnitsDirectory(
  db: AllUnitsDirectoryClient,
  opts?: { includeRetired?: boolean },
): Promise<UnitDirectoryEntry[]> {
  const [deptRows, divRows, ctrRows, coreRows, suppressions, deptAssignments, divAssignments, ctrAssignments] =
    await Promise.all([
      db.department.findMany({
        select: {
          code: true,
          name: true,
          slug: true,
          description: true,
          officialName: true,
          compactName: true,
          category: true,
          scholarCount: true,
          source: true,
        },
      }),
      db.division.findMany({
        select: {
          code: true,
          name: true,
          slug: true,
          description: true,
          scholarCount: true,
          source: true,
          deptCode: true,
          department: { select: { name: true } },
        },
      }),
      db.center.findMany({
        select: {
          code: true,
          name: true,
          slug: true,
          description: true,
          officialName: true,
          compactName: true,
          centerType: true,
          // NB: `scholarCount` is deliberately NOT selected — the column is never
          // maintained for centers. Counted live below.
          sortOrder: true,
          source: true,
        },
      }),
      db.core.findMany({
        select: {
          id: true,
          name: true,
          description: true,
          source: true,
          leaders: {
            orderBy: { sortOrder: "asc" },
            take: 1,
            select: { cwid: true, interim: true },
          },
        },
      }),
      db.suppression.findMany({
        where: {
          entityType: { in: ["department", "division", "center"] },
          revokedAt: null,
        },
        select: { entityType: true, entityId: true },
      }),
      // #2542 contract A — chair/director is an `OrgUnitRoleAssignment` row;
      // `Department.chairCwid` no longer exists as a read source. A sibling
      // query rather than a nested select, because the assignment is
      // polymorphic on (entityType, entityId) with no FK to `department`.
      // Unfiltered by code, same O(1)-in-unit-count rationale as the center
      // query below. Adds no value import — this file reaches the CLIENT
      // bundle via `components/edit/home-panel.tsx`, see the header note.
      db.orgUnitRoleAssignment.findMany({
        where: {
          entityType: "department",
          roleKey: { in: [DEPARTMENT_CHAIR_ROLE_KEY, DEPARTMENT_DIRECTOR_ROLE_KEY] },
        },
        select: { entityId: true, cwid: true, interim: true },
        orderBy: { sortOrder: "asc" },
      }),
      // Same shape for division chief — `Division.chiefCwid` no longer exists.
      db.orgUnitRoleAssignment.findMany({
        where: { entityType: "division", roleKey: DIVISION_CHIEF_ROLE_KEY },
        select: { entityId: true, cwid: true, interim: true },
        orderBy: { sortOrder: "asc" },
      }),
      // #2542 — the director is an `OrgUnitRoleAssignment` row. A sibling query
      // rather than a nested select, because the assignment is polymorphic on
      // (entityType, entityId) with no FK to `center`. Unfiltered by code: this
      // table holds at most one row per center per leadership role, so fetching
      // all of them is smaller than the `in` list would be, and it keeps the whole
      // thing O(1) in unit count. Adds no value import — this file reaches the
      // CLIENT bundle via `components/edit/home-panel.tsx`, see the header note.
      db.orgUnitRoleAssignment.findMany({
        where: { entityType: CENTER_ENTITY_TYPE, roleKey: DIRECTOR_ROLE_KEY },
        select: { entityId: true, cwid: true, interim: true },
        orderBy: { sortOrder: "asc" },
      }),
    ]);

  // First row per unit wins, matching the old nested `take: 1` / column read.
  function firstByEntity(rows: Array<{ entityId: string; cwid: string; interim: boolean }>) {
    const out = new Map<string, { cwid: string; interim: boolean }>();
    for (const a of rows) {
      if (!out.has(a.entityId)) out.set(a.entityId, { cwid: a.cwid, interim: a.interim });
    }
    return out;
  }
  const deptChair = firstByEntity(deptAssignments);
  const divChief = firstByEntity(divAssignments);
  const ctrDirector = firstByEntity(ctrAssignments);


  // One Set of `${kind}:${code}` for the retired flag — no per-unit lookup.
  const retiredSet = new Set(suppressions.map((s) => `${s.entityType}:${s.entityId}`));

  // Centers count live: `Center.scholarCount` is never maintained. Two
  // batched queries, so the directory stays O(1) in the number of centers.
  const centerCounts = await countActiveCenterMembersByCode(
    db,
    ctrRows.map((r) => r.code),
  );

  // One batched scholar name lookup for every leader cwid across all kinds.
  const leaderCwids = [
    ...deptRows.map((r) => deptChair.get(r.code)?.cwid ?? null),
    ...divRows.map((r) => divChief.get(r.code)?.cwid ?? null),
    ...ctrRows.map((r) => ctrDirector.get(r.code)?.cwid ?? null),
    ...coreRows.map((r) => r.leaders[0]?.cwid ?? null),
  ].filter((c): c is string => !!c && c.length > 0);
  const uniqueLeaders = [...new Set(leaderCwids)];
  const nameMap = new Map<string, string>();
  if (uniqueLeaders.length > 0) {
    const rows = await db.scholar.findMany({
      where: { cwid: { in: uniqueLeaders } },
      select: { cwid: true, preferredName: true },
    });
    for (const row of rows) nameMap.set(row.cwid, row.preferredName);
  }
  // A Cornell leader is stored under a NetID and may have no scholar row.
  // Queried through `db`: importing `lib/api/external-members.ts` here would
  // pull prisma into the client bundle.
  const unnamed = uniqueLeaders.filter((c) => !nameMap.has(c));
  if (unnamed.length > 0 && isCornellDirectoryMembersEnabled()) {
    const rows = await db.externalMember.findMany({
      where: { cuid: { in: unnamed } },
      select: { cuid: true, displayName: true },
    });
    for (const row of rows) nameMap.set(row.cuid, row.displayName);
  }

  // Resolve a leader's display name: external overlay (by unit code) → scholar
  // table → null. Null (never the bare cwid) is the curation-gap signal.
  function resolveLeader(code: string, leaderCwid: string | null): string | null {
    const external = EXTERNAL_LEADERS[code];
    if (external) return external.name;
    if (leaderCwid && nameMap.has(leaderCwid)) return nameMap.get(leaderCwid) ?? null;
    return null;
  }

  const entries: UnitDirectoryEntry[] = [
    ...deptRows.map(
      (r): UnitDirectoryEntry => ({
        kind: "department",
        code: r.code,
        name: r.name,
        officialName: officialUnitName(r),
        compactName: compactUnitName(r),
        description: r.description,
        slug: r.slug,
        kindLabel: unitKindLabel("department", STUDENT_PROGRAM_DEPT_NAMES.has(r.name)),
        educational: STUDENT_PROGRAM_DEPT_NAMES.has(r.name),
        category: r.category,
        centerType: null,
        leaderCwid: deptChair.get(r.code)?.cwid ?? null,
        leaderName: resolveLeader(r.code, deptChair.get(r.code)?.cwid ?? null),
        leaderInterim: deptChair.get(r.code)?.interim ?? false,
        scholarCount: r.scholarCount,
        source: r.source,
        parentDeptCode: null,
        parentDeptName: null,
        sortOrder: null,
        retired: retiredSet.has(`department:${r.code}`),
        href: unitEditHref("department", r.code),
      }),
    ),
    ...divRows.map(
      (r): UnitDirectoryEntry => ({
        kind: "division",
        code: r.code,
        name: r.name,
        // Divisions have no official/compact columns — the resolvers see only
        // `name`, so both coalesce to it (graceful degradation).
        officialName: officialUnitName({ name: r.name }),
        compactName: compactUnitName({ name: r.name }),
        description: r.description,
        slug: r.slug,
        kindLabel: unitKindLabel(
          "division",
          STUDENT_PROGRAM_DEPT_NAMES.has(r.department?.name ?? ""),
        ),
        educational: STUDENT_PROGRAM_DEPT_NAMES.has(r.department?.name ?? ""),
        category: null,
        centerType: null,
        leaderCwid: divChief.get(r.code)?.cwid ?? null,
        leaderName: resolveLeader(r.code, divChief.get(r.code)?.cwid ?? null),
        leaderInterim: divChief.get(r.code)?.interim ?? false,
        scholarCount: r.scholarCount,
        source: r.source,
        parentDeptCode: r.deptCode,
        parentDeptName: r.department?.name ?? null,
        sortOrder: null,
        retired: retiredSet.has(`division:${r.code}`),
        href: unitEditHref("division", r.code),
      }),
    ),
    ...ctrRows.map(
      (r): UnitDirectoryEntry => ({
        kind: "center",
        code: r.code,
        name: r.name,
        officialName: officialUnitName(r),
        compactName: compactUnitName(r),
        description: r.description,
        slug: r.slug,
        kindLabel: unitKindLabel("center"),
        category: null,
        centerType: r.centerType === "institute" ? "institute" : "center",
        leaderCwid: ctrDirector.get(r.code)?.cwid ?? null,
        leaderName: resolveLeader(r.code, ctrDirector.get(r.code)?.cwid ?? null),
        leaderInterim: ctrDirector.get(r.code)?.interim ?? false,
        scholarCount: centerCounts.get(r.code) ?? 0,
        source: r.source,
        // Centers are NOT modeled with a parent-dept FK — always null.
        parentDeptCode: null,
        parentDeptName: null,
        sortOrder: r.sortOrder,
        retired: retiredSet.has(`center:${r.code}`),
        href: unitEditHref("center", r.code),
      }),
    ),
    ...coreRows.map((r): UnitDirectoryEntry => {
      const leaderCwid = r.leaders[0]?.cwid ?? null;
      return {
        kind: "core",
        code: r.id,
        name: r.name,
        officialName: officialUnitName({ name: r.name }),
        compactName: compactUnitName({ name: r.name }),
        description: r.description,
        // No slug column — the id is the only stable identifier (unused by
        // the rendering component today).
        slug: r.id,
        kindLabel: unitKindLabel("core"),
        category: null,
        centerType: null,
        leaderCwid,
        // Skips the external-leader overlay `resolveLeader` checks for the
        // other kinds — that config is keyed by dept/center unit code and a
        // core never participates in it.
        leaderName: leaderCwid ? (nameMap.get(leaderCwid) ?? null) : null,
        leaderInterim: r.leaders[0]?.interim ?? false,
        // Cores have no roster concept.
        scholarCount: 0,
        source: r.source,
        parentDeptCode: null,
        parentDeptName: null,
        sortOrder: null,
        // Suppression explicitly excludes entityType="core" by design
        // (core-as-org-unit-plan.md) — never retired.
        retired: false,
        href: unitEditHref("core", r.id),
      };
    }),
  ];

  const visible = opts?.includeRetired ? entries : entries.filter((e) => !e.retired);

  // Kind-then-name order. The component regroups by kind, but a stable overall
  // sort keeps the data predictable for tests and any flat consumer.
  const KIND_ORDER: Record<UnitPageKind, number> = {
    department: 0,
    division: 1,
    center: 2,
    // Cores sort last — a newer, still-thinner unit kind than the other three.
    core: 3,
  };
  return visible.sort(
    (a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.name.localeCompare(b.name),
  );
}
