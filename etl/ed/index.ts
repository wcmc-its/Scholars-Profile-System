/**
 * ED LDAP ETL — Phase 4a.
 *
 * Pulls active academic faculty from the WCM Enterprise Directory and writes
 * them to the Scholar table. ED is the chain head per Q5'; it produces the
 * canonical CWID set that downstream ETLs join to.
 *
 * Behavior per the design decisions:
 *   - One row per CWID. Records without a CWID skipped.
 *   - Slug derived from preferredName via lib/slug.ts (Q3').
 *   - Collision suffixing in CWID-creation order (older scholars keep
 *     unsuffixed slug; new arrivals get -2, -3, ...). For a fresh ETL,
 *     CWID-lex order is a reasonable proxy for created_at.
 *   - Soft-delete (Q4'): scholars present last run but missing this run get
 *     deletedAt=now(). Reactivated scholars (deletedAt cleared on reappearance).
 *   - Schema-stable: drops only scholar-row data, NOT the publication/grant
 *     tables (those are owned by their respective ETLs).
 *
 * Production: replace this with a Lambda triggered nightly via EventBridge.
 *
 * Usage: `npm run etl:ed`
 */
import { db } from "../../lib/db";
import { assertPruneVolume, assertSourceVolume } from "../../lib/etl-guard";
import { detectDivisionChief, type ChiefVerdict } from "./chief-detection";
import {
  NON_ACADEMIC_DEPT_NAMES,
  STUDENT_PROGRAM_CATCH_ALL_DIV_NAMES,
  STUDENT_PROGRAM_DEPT_NAMES,
} from "../../lib/non-academic-units";
import { resolveScholarTitles } from "@/lib/title-resolution";
import { refreshWcmNamesakes } from "./namesakes";
import { refreshWcmAppointments } from "./wcm-appointments";
import { syncVolunteerMentors } from "./volunteers";
import {
  loadUnitOverridesForETL,
  resolveUnitLeaderForETL,
  resolveUnitSlugForETL,
} from "./unit-overrides";
import { DEPARTMENT_CATEGORIES } from "@/lib/department-categories";
import { DEPARTMENT_NAMES } from "@/lib/department-names";
import { deriveProfessorialRank } from "@/lib/faculty-rank";
import { isTitleResolutionEnabled } from "@/lib/edit/title-picker";
import { isDegreePickerEnabled } from "@/lib/degree-picker";
import { loadAsmsDefaultPostnominals, loadResolvedDegreePicks } from "@/lib/edit/degree-picks.server";
import { formerFacultyRole } from "@/lib/mentee-suggestions/kind";
import type { RoleCategory } from "@/lib/eligibility";
import { deriveSlug, nextAvailableSlug, reconcileScholarSlug } from "@/lib/slug";
import { classifyByExternalId } from "@/lib/etl/reconcile";
import { appointmentContentKey } from "@/lib/etl/content-keys";
import { looksLikeArtifactAppointment, PRE_START_ACADEMIC_TITLE } from "@/lib/appointment-artifacts";
import { Prisma, type PrismaClient } from "@/lib/generated/prisma/client";
import {
  DEPARTMENT_CHAIR_ROLE_KEY,
  DEPARTMENT_DIRECTOR_ROLE_KEY,
  DIVISION_CHIEF_ROLE_KEY,
  departmentLeaderRoleKey,
  orgUnitRoleSeedRows,
} from "@/lib/org-unit-roles";
import {
  collapseEmployeeRecordsByCwid,
  type EdFacultyAppointment,
  type EdFacultyEntry,
  type EdNypAffiliateTitle,
  type EdPostdocEmploymentRecord,
  fetchActiveEmployeeRecords,
  fetchActiveFaculty,
  fetchActiveMembersByCwid,
  fetchActiveFacultyAppointments,
  fetchActiveNypAffiliates,
  fetchHistoricalFacultyAppointments,
  fetchAllPostdocEmploymentRecords,
  fetchAllVolunteerRoleRecords,
  fetchDoctoralStudents,
  fetchFacultySorDegrees,
  fetchPersonNamesByCwid,
  labPiNameKey,
  personNameKey,
  openLdap,
} from "@/lib/sources/ldap";

/** Level2 names that should be promoted to dept (level1) status. The
 *  WCM Library appears as level2 under Information Technologies and
 *  Services in LDAP, but is an academic dept in its own right.
 *  Scholars whose primary appointment has level2 == one of these get
 *  level2 used as their dept (level2 code → deptCode, level2 name →
 *  deptName) and no division — see `resolveOrgUnit` in main(). */
const PROMOTE_LEVEL2_TO_DEPT = new Set<string>(["Library"]);

/**
 * #2226 — the organization label an Appointment row carries.
 *
 * `EdFacultyAppointment.organization` is the RAW level1 org-unit name, so a
 * promoted level2 unit (see PROMOTE_LEVEL2_TO_DEPT) would write its
 * non-academic parent — Library appointments landed as "Information
 * Technologies and Services". The scholar's unit line and department page
 * already resolve through the promotion, so the sidebar contradicted itself:
 * the affiliation read Library while the Appointments card below it read ITS.
 *
 * Apply the same promotion here so both surfaces name the same unit. The
 * label is the ED level2 name, which is exactly what `resolveOrgUnit` stores
 * as `Department.name` for the promoted code.
 */
export function appointmentOrganization(a: {
  organization: string | null;
  divName: string | null;
}): string {
  if (a.divName && PROMOTE_LEVEL2_TO_DEPT.has(a.divName)) return a.divName;
  return a.organization ?? "Weill Cornell Medicine";
}

/**
 * #2206 — the `Scholar.postnominal` value written for one ED entry. The
 * people-branch `weillCornellEduDegree` wins when present; otherwise fall back
 * to the faculty SOR parent record's degree (fetchFacultySorDegrees), the same
 * SOR-parent source doctoral students already get theirs from. Last, the
 * scholar's own ASMS degrees (`loadAsmsDefaultPostnominals`): ED sends no
 * degree for postdocs, fellows or non-faculty academics, so without this they
 * all rendered bare until someone ticked the degree picker. Blank → null so
 * the profile renders a bare name rather than "Name, ".
 */
export function resolvePostnominal(
  entryDegree: string | null | undefined,
  sorDegree: string | null | undefined,
  asmsDegree?: string | null,
): string | null {
  return entryDegree?.trim() || sorDegree?.trim() || asmsDegree?.trim() || null;
}

/**
 * Derive the role-category bucket for the algorithmic-surface eligibility carve.
 *
 * Spec source: design-spec-v1.7.1.md:352-356 describes the *policy intent* using a
 * leaf-level person-type taxonomy ("Full-Time WCMC Faculty", "Postdoc", "Fellow",
 * etc.) and a separate FTE=100 attribute.
 *
 * LDAP reality (probe 2026-05-04, debug session recent-contributions-hidden):
 *   - weillCornellEduPersonTypeCode is multi-valued, with the umbrella value
 *     "academic" first (~8,913 entries) and leaf-level codes carried later in
 *     the same array (e.g. "academic-faculty-weillfulltime",
 *     "academic-nonfaculty-postdoc", "academic-nonfaculty-postdoc-fellow").
 *   - weillCornellEduPrimaryPersonTypeCode is single-valued and carries the
 *     canonical leaf classification: "employee-faculty-new-york-fulltime",
 *     "employee-postdoc-new-york", "faculty-affiliated-non-employee", etc.
 *   - weillCornellEduFTE is NOT populated for any active scholar; the FTE=100
 *     signal is encoded into the type-code string itself ("-fulltime"/
 *     "-weillfulltime"). The strict fte === 100 check from the original
 *     implementation matched zero rows and tagged all 8,913 active scholars as
 *     "affiliated_faculty", which then dropped them from ELIGIBLE_ROLES and
 *     hid every algorithmic surface (Recent contributions, etc.).
 *
 * This implementation reads BOTH the scalar primary code and the multi-valued
 * array, applies the spec's policy buckets, and falls through to
 * "affiliated_faculty" only for genuinely affiliated entries.
 *
 * Order matters: doctoral_student fires before any faculty/postdoc check so
 * a PHD student pulled from ou=students with a residual personTypeCode does
 * not get re-classified.
 */
/**
 * Active-member guard for an ED-detected unit leader (dept chair / division
 * chief). ED does NOT drop a chair/chief appointment title when a person
 * expires, so a title-matched candidate can be someone whose person entry is
 * `weillCornellEduActiveMember=FALSE`. Returns the CWID to write, or `null`
 * when the candidate is not an active member — so the direct upsert self-clears
 * the stale assignment.
 *
 * `guardApplied` is false when the active-member lookup could NOT run (e.g. the
 * LDAP query threw). In that case the candidate is retained unchanged, so a
 * transient directory error never mass-clears every chair/chief.
 *
 * Exported for unit tests (tests/unit/etl-ed-active-leader-guard.test.ts).
 */
export function guardActiveLeaderCwid(
  candidateCwid: string | null,
  activeByCwid: Map<string, boolean>,
  guardApplied: boolean,
): string | null {
  if (!candidateCwid) return null;
  if (!guardApplied) return candidateCwid;
  return activeByCwid.get(candidateCwid.toLowerCase()) === true ? candidateCwid : null;
}

/** The Prisma surface `writeUnitLeaderAssignment` needs — base client or interactive tx. */
type UnitLeaderAssignmentWriteClient = Pick<PrismaClient, "orgUnitRole" | "orgUnitRoleAssignment">;

/**
 * #2542 contract A — write one department/division leader onto
 * `OrgUnitRoleAssignment`, the sole leader store (the `chairCwid` /
 * `chiefCwid` column dual-write retired with this ticket). Override
 * precedence needs no separate handling here: `resolveUnitLeaderForETL`
 * resolves the value upstream (override, detection, or explicit vacancy)
 * before any call site runs.
 *
 * Seeds the kind's vocabulary first (`skipDuplicates`), exactly as the three
 * app write paths do (`app/api/edit/unit/route.ts:726-729`) — a unit
 * predating the backfill has no vocabulary row yet, and the assignment's FK
 * throws MySQL 1452 without it.
 *
 * `cwid: null` (an explicit vacancy, or no candidate detected this run)
 * DELETES the row rather than leaving a stale holder behind — a vacancy that
 * still renders the prior leader is exactly the silent-divergence failure
 * this phase exists to prevent.
 *
 * `otherRoleKey` is department-only: it names the sibling leadership key
 * (`chair` <-> `director`) so a `category` flip between runs removes the
 * STALE key's row instead of leaving a department holding both. Divisions
 * have no sibling key and omit it.
 *
 * Exported for unit tests (tests/unit/etl-ed-unit-leader-assignment.test.ts).
 */
export async function writeUnitLeaderAssignment(
  client: UnitLeaderAssignmentWriteClient,
  params: {
    entityType: "department" | "division";
    entityId: string;
    roleKey: string;
    otherRoleKey?: string;
    cwid: string | null;
  },
): Promise<void> {
  const { entityType, entityId, roleKey, otherRoleKey, cwid } = params;
  await client.orgUnitRole.createMany({
    data: orgUnitRoleSeedRows(entityType),
    skipDuplicates: true,
  });
  if (otherRoleKey) {
    await client.orgUnitRoleAssignment.deleteMany({
      where: { entityType, entityId, roleKey: otherRoleKey },
    });
  }
  await client.orgUnitRoleAssignment.deleteMany({
    where: { entityType, entityId, roleKey },
  });
  if (cwid !== null) {
    await client.orgUnitRoleAssignment.create({
      data: { entityType, entityId, cwid, roleKey },
    });
  }
}

/** The Prisma surface `loadDeptLeaderMap` needs — base client or interactive tx. */
type DeptLeaderMapReadClient = Pick<PrismaClient, "orgUnitRoleAssignment">;

/**
 * #2542 contract A — D-04 manager-graph chief detection's anchor:
 * department code -> its leader's CWID. A department holds exactly one of
 * the CHAIR/DIRECTOR keys (enforced by `writeUnitLeaderAssignment`'s
 * `otherRoleKey` swap), so reading both keys here is exactly what the
 * retired `department.chairCwid` column carried for EVERY department —
 * including an administrative department, whose leader is stored under the
 * DIRECTOR key, not CHAIR. Querying CHAIR alone silently drops those
 * departments' leaders, clearing every division chief beneath them to GAP.
 *
 * Exported for unit tests (tests/unit/etl-ed-unit-leader-assignment.test.ts).
 */
export async function loadDeptLeaderMap(
  client: DeptLeaderMapReadClient,
): Promise<Map<string, string>> {
  const deptChairs = new Map<string, string>();
  for (const a of await client.orgUnitRoleAssignment.findMany({
    where: {
      entityType: "department",
      roleKey: { in: [DEPARTMENT_CHAIR_ROLE_KEY, DEPARTMENT_DIRECTOR_ROLE_KEY] },
    },
    select: { entityId: true, cwid: true },
  })) {
    deptChairs.set(a.entityId, a.cwid);
  }
  return deptChairs;
}

/**
 * Whether the historical (ED-HISTORICAL, faculty:expired) appointment
 * reconcile should run for this pass. Mirrors the NYP affiliate guard
 * (issue #162): a SUCCESSFUL fetch returning zero rows is a suspected
 * truncated/misscoped read (an ACL/scope change, etc.), not evidence that no
 * historical appointments exist — reconciling per-scholar against an empty
 * incoming set would tombstone every existing ED-HISTORICAL row, including
 * curator `showOnProfile` reveals. Only a successful, non-empty fetch is
 * eligible to reconcile; a failed fetch or a successful-but-empty one leaves
 * existing rows untouched.
 *
 * Exported for unit tests (tests/unit/etl-ed-historical-appointments.test.ts).
 */
export function shouldReconcileHistoricalAppointments(
  fetchSucceeded: boolean,
  rowCount: number,
): boolean {
  return fetchSucceeded && rowCount > 0;
}

type ResolvedOrgUnit = {
  deptCode: string | null;
  divCode: string | null;
  deptName: string | null;
  divName: string | null;
};

/**
 * The org unit of an enrolled doctoral student in a student-program unit
 * (`STUDENT_PROGRAM_DEPT_NAMES`), read off the person entry: level1 is the
 * program parent (the Department), level2 the program (the Division), except
 * the catch-all level2, which is no program. Null for everyone else, including
 * faculty and staff whose level1 is the same unit.
 *
 * These rows exist for access control only (lib/non-academic-units.ts).
 *
 * Exported for unit tests (tests/unit/etl-ed-student-program-unit.test.ts).
 */
export function resolveStudentProgramUnit(f: EdFacultyEntry): ResolvedOrgUnit | null {
  if (!deriveRoleCategory(f).startsWith("doctoral_student")) return null;
  if (!f.deptCode || !f.orgUnit || !STUDENT_PROGRAM_DEPT_NAMES.has(f.orgUnit)) return null;
  const inProgram =
    !!f.level2Code && !!f.level2Name && !STUDENT_PROGRAM_CATCH_ALL_DIV_NAMES.has(f.level2Name);
  return {
    deptCode: f.deptCode,
    deptName: f.orgUnit,
    divCode: inProgram ? f.level2Code : null,
    divName: inProgram ? f.level2Name : null,
  };
}

/**
 * `Scholar.primaryDepartment` for a resolved department name. Null for a
 * non-academic unit: the column feeds public surfaces (the Funding facet, the
 * search classifier vocabulary), which a student-program unit must stay off.
 *
 * Exported for unit tests (tests/unit/etl-ed-student-program-unit.test.ts).
 */
export function primaryDepartmentDisplayFor(deptName: string | null): string | null {
  return deptName && !NON_ACADEMIC_DEPT_NAMES.has(deptName) ? deptName : null;
}

// Exported for unit tests (tests/unit/etl-ed-role-category.test.ts).
export function deriveRoleCategory(f: EdFacultyEntry): RoleCategory {
  if (f.ou === "students" && f.degreeCode === "PHD") return "doctoral_student";
  if (f.ou === "students" && f.degreeCode === "MD") return "doctoral_student_md";

  const primary = f.primaryPersonTypeCode ?? "";
  const codes = f.personTypeCodes;
  const has = (needle: string) => codes.includes(needle);

  // Full-time faculty — the canonical signal is the scalar primary code
  // "employee-faculty-{location}-fulltime" (covers New York and Qatar campuses).
  // Fallback: the multi-valued array carries "academic-faculty-weillfulltime"
  // for any entry where the primary scalar is missing or stale.
  if (
    primary === "employee-faculty-new-york-fulltime" ||
    primary === "employee-faculty-qatar-fulltime" ||
    has("academic-faculty-weillfulltime")
  ) {
    return "full_time_faculty";
  }

  // Postdoc — scalar covers employee + non-employee variants; array fallback
  // handles entries where primary is null but the leaf code is present.
  if (
    primary === "employee-postdoc-new-york" ||
    primary === "affiliate-postdoc-non-employee" ||
    has("academic-nonfaculty-postdoc")
  ) {
    // The "-fellow" suffix in the array distinguishes research fellows from
    // career postdocs. Fellow takes precedence per spec §"Algorithmic surface
    // eligibility carve" (Postdoc + Fellow are listed separately).
    if (has("academic-nonfaculty-postdoc-fellow")) return "fellow";
    return "postdoc";
  }

  // Standalone fellow (no postdoc designation in the array) — keep the branch
  // for forward-compat in case the schema starts emitting a fellow-only code.
  if (has("academic-nonfaculty-postdoc-fellow")) return "fellow";

  // Emeritus — its own RoleCategory, and a terminal, publicly meaningful
  // faculty status. #2211: this leaf used to be folded into the affiliated
  // bucket below, so `role_category='emeritus'` had ZERO rows in prod and no
  // consumer (dashboard strata, the #506 dean's-office outreach cascade) could
  // segment emeritus faculty at all.
  //
  // Placement is load-bearing. BEFORE the affiliated bucket, because an
  // emeritus professor almost always also carries
  // `faculty-affiliated-non-employee` / voluntary / courtesy — leaving the
  // check below would make the branch unreachable all over again. AFTER
  // full-time / postdoc / fellow, because an ACTIVE appointment still wins: no
  // scholar leaves `full_time_faculty`, so the eligibility carve
  // (ELIGIBLE_ROLES / TOP_SCHOLARS_ELIGIBLE_ROLES) is untouched by this change.
  if (has("academic-faculty-emeritus")) return "emeritus";

  // Part-time faculty — WCM employees on a part-time appointment. They used to
  // fold into the affiliated bucket below, so a full-time professor who went
  // part-time showed as "Affiliated faculty" (a voluntary/courtesy label) and
  // dropped off every eligibility-carve surface. Same placement rule as
  // emeritus: before the affiliated bucket, after the active full-time check.
  // ponytail: primary `employee-faculty-*-parttime` is inferred from the
  // `-fulltime` spelling above; the array leaf is the confirmed signal.
  if (
    /^employee-faculty-.+-parttime$/.test(primary ?? "") ||
    has("academic-faculty-weillparttime")
  ) {
    return "part_time_faculty";
  }

  // Affiliated faculty — the dominant bucket: voluntary, adjunct, courtesy,
  // visiting, and the catch-all "faculty-affiliated-non-employee"
  // primary value. Per design-spec-v1.7.1.md:354 these are explicitly NOT
  // eligible-carve scholars.
  if (
    primary === "faculty-affiliated-non-employee" ||
    has("academic-faculty-voluntary") ||
    has("academic-faculty-adjunct") ||
    has("academic-faculty-courtesy") ||
    has("academic-faculty-visiting")
  ) {
    return "affiliated_faculty";
  }

  // Non-faculty academic — research-track, lab-staff academic appointments
  // that are NOT postdoc / fellow.
  if (primary === "employee-academic-new-york" || has("academic-nonfaculty")) {
    return "non_faculty_academic";
  }

  // Instructor / Lecturer — discrete academic-faculty leaves.
  if (has("academic-faculty-instructor")) return "instructor";
  if (has("academic-faculty-lecturer")) return "lecturer";

  // Non-academic employees (rare in the active-faculty filter; usually filtered
  // out upstream, but the catch is defensive).
  if (primary === "employee-staff-new-york" || has("employee-nonacademic")) {
    return "non_academic";
  }

  // WCM alumnus (ED person-type `affiliate-alumni`). Placed last so an alum who
  // also holds a current appointment (faculty / postdoc / etc.) is classified by
  // that active role above; only a *pure* alumnus reaches here. Previously these
  // fell through to the `affiliated_faculty` catch-all, wrongly giving them a
  // faculty profile + facet. A hidden identity class (lib/eligibility.ts) —
  // soft-deleted below so every display site drops them, publications retained
  // via the #718 alumni keep-rule. NOTE: confirm the exact ED code at activation.
  if (primary === "affiliate-alumni" || has("affiliate-alumni")) {
    return "affiliate_alumni";
  }

  // Catch-all: anything else gets "affiliated_faculty". This includes
  // "academic-prestart" (entry exists in ED but appointment hasn't started),
  // residual academic-only entries, and unknown leaves.
  return "affiliated_faculty";
}

/** Detect whether the scholar likely has a public physician profile at
 *  weillcornell.org. ED LDAP carries clinical signals as multi-valued person-
 *  type codes — "affiliate-nyp-clinical" and "affiliate-nyp-*-credentialed"
 *  are reliable proxies for "is a clinician with a Cornell Health profile".
 *  Pure researchers / non-clinical faculty don't carry these codes, so the
 *  link defaults to absent (design spec v1.7.1 absence-as-default rule). */
function inferHasClinicalProfile(personTypeCodes: string[]): boolean {
  return personTypeCodes.some((c) => /clinical|credentialed/i.test(c));
}

/**
 * Replace the scholar's ED-source appointments with the structured rows from
 * the WOOFA SOR (`ou=faculty,ou=sors`). Caller passes the per-scholar slice
 * of `fetchActiveFacultyAppointments()` output (already filtered to status =
 * faculty:active). Each row carries its own department, real start/end dates,
 * and `isPrimary` flag — much richer than the multi-valued `title` attribute
 * on the person entry, which mixed clinical/admin roles in alongside academic
 * appointments and had no per-row dates or status.
 *
 * Idempotent: deletes ED-source appointments for this scholar first. Other
 * sources' appointments (none today, but ASMS may add historical rows later)
 * are preserved. Scholars with no SOR rows (rare — typically PHD students
 * pulled in via the ou=students branch) end up with zero appointments and
 * the profile sidebar simply omits the section.
 */
async function refreshEdAppointments(
  cwid: string,
  appts: EdFacultyAppointment[],
): Promise<void> {
  // Issue #352 — reconcile this scholar's ED appointments by externalId
  // (ED-FACULTY-{SORID}) instead of delete-and-recreate, so each row keeps its
  // uuid PK across runs for the manual-override layer (ADR-005). Scoped to
  // {cwid, source:"ED"}: a scholar not processed this run keeps their rows,
  // and the ED-NYP / Jenzabar appointment sources are untouched.
  const incoming = appts.map((a) => ({
    cwid: a.cwid,
    title: a.title,
    organization: appointmentOrganization(a),
    startDate: a.startDate,
    endDate: a.endDate,
    isPrimary: a.isPrimary,
    isInterim: false,
    externalId: a.externalId,
    source: "ED",
  }));
  const existing = await db.write.appointment.findMany({
    where: { cwid, source: "ED" },
    select: {
      externalId: true, cwid: true, title: true, organization: true,
      startDate: true, endDate: true, isPrimary: true, isInterim: true,
      source: true,
    },
  });
  const plan = classifyByExternalId({
    incoming,
    existing,
    contentKey: appointmentContentKey,
  });
  if (plan.duplicateExternalIds.length > 0) {
    // Previously swallowed by createMany({ skipDuplicates }); surface it so a
    // scholar with two ED SOR rows sharing one SORID is visible upstream.
    console.warn(
      `[ED appointments] ${cwid}: source emitted ${plan.duplicateExternalIds.length} ` +
        `duplicate appointment SORID(s) (last wins): ${plan.duplicateExternalIds.join(", ")}`,
    );
  }
  if (plan.toCreate.length > 0) {
    try {
      // Fast path: batch-insert the genuinely new rows.
      await db.write.appointment.createMany({ data: plan.toCreate });
    } catch (err) {
      // external_id is GLOBALLY unique, but this reconcile runs per-cwid, so a
      // toCreate row can collide with a row the same external_id already owns
      // under a DIFFERENT cwid — an ED-FACULTY-{SORID} shared across people or
      // migrated between them. That P2002 used to abort the entire ED nightly.
      // Fall back to per-row upsert so the row is reassigned to this cwid, and
      // log each reassignment: a genuinely shared SORID is a source anomaly to
      // escalate to the ED owner, while a benign cwid migration just proceeds.
      // createMany is one atomic statement (InnoDB), so nothing was inserted.
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) {
        throw err;
      }
      for (const a of plan.toCreate) {
        const clash = await db.write.appointment.findUnique({
          where: { externalId: a.externalId },
          select: { cwid: true },
        });
        if (clash && clash.cwid !== a.cwid) {
          console.warn(
            `[ED appointments] external_id ${a.externalId} reassigned cwid ` +
              `${clash.cwid} -> ${a.cwid} (SORID shared across / migrated between people)`,
          );
        }
        await db.write.appointment.upsert({
          where: { externalId: a.externalId },
          create: a,
          update: { ...a, lastRefreshedAt: new Date() },
        });
      }
    }
  }
  for (const a of plan.toUpdate) {
    await db.write.appointment.update({
      where: { externalId: a.externalId },
      data: { ...a, lastRefreshedAt: new Date() },
    });
  }
  if (plan.staleExternalIds.length > 0) {
    await db.write.appointment.deleteMany({
      where: { cwid, source: "ED", externalId: { in: plan.staleExternalIds } },
    });
  }
}

/** Source tag for historical (faculty:expired) appointments. Distinct from
 *  "ED" so the active-faculty refresh (refreshEdAppointments) never touches
 *  these rows, and so the read layer shows them on the public profile unless
 *  a curator hides one (Appointment.showOnProfile). */
const HISTORICAL_APPOINTMENT_SOURCE = "ED-HISTORICAL";

/**
 * Reconcile this scholar's historical (faculty:expired) appointments from the
 * WOOFA SOR. Mirrors refreshEdAppointments but scoped to {cwid,
 * source:"ED-HISTORICAL"} so the two populations never clobber each other.
 *
 * Curator-hide invariant: `showOnProfile` is written ONLY on INSERT
 * (defaulted true, EXCEPT a `looksLikeArtifactAppointment` row which defaults
 * false — flipped 2026-08, see #1323 follow-up: hiding prior appointments by
 * default made faculty look newly arrived, but showing WOOFA's effective-
 * dating artifacts by default replaced that problem with a confusing one. A
 * `PRE_START_ACADEMIC_TITLE` row is EXEMPT from that duration check and always
 * defaults true instead — its visibility rule lives at read time in
 * lib/api/profile.ts, see lib/appointment-artifacts.ts for why), and
 * is NEVER part of an UPDATE — so a row a curator hid or revealed stays that
 * way across ETL reruns. The content key (appointmentContentKey) does not
 * hash showOnProfile, so toggling visibility causes no reconcile churn.
 * Rows created before the 2026-08 flip need one-time backfills —
 * scripts/backfill-reveal-historical-appointments.ts (reveal) and
 * scripts/suppress-artifact-historical-appointments.ts (re-hide artifacts) —
 * since only NEW inserts pick up these defaults.
 */
async function refreshHistoricalAppointments(
  cwid: string,
  appts: EdFacultyAppointment[],
): Promise<void> {
  // Built WITHOUT showOnProfile so the field is set only when mapping
  // plan.toCreate to createMany data below — never on update.
  const incoming = appts.map((a) => ({
    cwid: a.cwid,
    title: a.title,
    organization: appointmentOrganization(a),
    startDate: a.startDate,
    endDate: a.endDate,
    isPrimary: a.isPrimary,
    isInterim: false,
    externalId: a.externalId,
    source: HISTORICAL_APPOINTMENT_SOURCE,
  }));
  const existing = await db.write.appointment.findMany({
    where: { cwid, source: HISTORICAL_APPOINTMENT_SOURCE },
    select: {
      externalId: true, cwid: true, title: true, organization: true,
      startDate: true, endDate: true, isPrimary: true, isInterim: true,
      source: true,
    },
  });
  const plan = classifyByExternalId({
    incoming,
    existing,
    contentKey: appointmentContentKey,
  });
  if (plan.toCreate.length > 0) {
    // showOnProfile defaults to true on INSERT only, unless the row itself
    // looks like a WOOFA artifact — see invariant above.
    const withInsertVisibility = (a: (typeof plan.toCreate)[number]) => ({
      ...a,
      showOnProfile:
        a.title === PRE_START_ACADEMIC_TITLE ||
        !looksLikeArtifactAppointment(a.startDate, a.endDate),
    });
    try {
      await db.write.appointment.createMany({
        data: plan.toCreate.map(withInsertVisibility),
      });
    } catch (err) {
      // Same failure mode #1448 fixed for the active refresh: external_id is
      // GLOBALLY unique but this reconcile is scoped to {cwid, ED-HISTORICAL},
      // so a toCreate row can collide with the same SORID owned by another
      // cwid — or still parked under source "ED" for a scholar this run no
      // longer processes as active. createMany is one atomic statement
      // (InnoDB), so nothing was inserted; fall back to per-row upsert so the
      // row is reassigned instead of aborting the ED nightly. The update arm
      // never touches showOnProfile, so a curator's hide survives the move.
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) {
        throw err;
      }
      for (const a of plan.toCreate) {
        const clash = await db.write.appointment.findUnique({
          where: { externalId: a.externalId },
          select: { cwid: true, source: true },
        });
        if (clash && (clash.cwid !== a.cwid || clash.source !== a.source)) {
          console.warn(
            `[ED historical appointments] external_id ${a.externalId} reassigned ` +
              `${clash.cwid}/${clash.source} -> ${a.cwid}/${a.source}`,
          );
        }
        await db.write.appointment.upsert({
          where: { externalId: a.externalId },
          create: withInsertVisibility(a),
          update: { ...a, lastRefreshedAt: new Date() },
        });
      }
    }
  }
  for (const a of plan.toUpdate) {
    // No showOnProfile key here — a curator's hide must survive the update.
    await db.write.appointment.update({
      where: { externalId: a.externalId },
      data: { ...a, lastRefreshedAt: new Date() },
    });
  }
  if (plan.staleExternalIds.length > 0) {
    await db.write.appointment.deleteMany({
      where: {
        cwid,
        source: HISTORICAL_APPOINTMENT_SOURCE,
        externalId: { in: plan.staleExternalIds },
      },
    });
  }
}

/** NYP affiliate organization label shown on the profile sidebar. The title
 *  on these rows is the normalized role only ("Associate Physician"); the
 *  hospital name is carried on the Appointment.organization column so the
 *  existing renderer (title bold, organization muted) prints the two lines
 *  without bespoke layout code. */
const NYP_ORG_DISPLAY = "NewYork-Presbyterian Hospital";

/** Source tag for NYP affiliate appointments. Distinct from "ED" so the
 *  WCM faculty refresh (refreshEdAppointments) does NOT delete these rows,
 *  and so the read layer can pull them to the bottom of the appointments
 *  list (lib/api/profile.ts). */
const NYP_APPOINTMENT_SOURCE = "ED-NYP";

/** Rebuild every NYP affiliate appointment in one pass. The NYP SOR fetch
 *  returns the full active set, so a global delete + insert is correct and
 *  cheaper than per-scholar deletes. Filters out rows whose CWID is not in
 *  the scholar table (the NYP SOR carries people the WCM faculty/student
 *  branches don't pull in — we only attach NYP titles to existing scholars).
 *  Dedupes (cwid, normalizedTitle) so a scholar with two NYP rows of the
 *  same normalized role gets a single sidebar entry. */
async function refreshNypAffiliateAppointments(
  rows: EdNypAffiliateTitle[],
  knownCwids: Set<string>,
): Promise<{
  written: number;
  created: number;
  updated: number;
  tombstoned: number;
  skippedUnknownCwid: number;
}> {
  let skippedUnknownCwid = 0;
  const seen = new Set<string>();
  const incoming: {
    cwid: string;
    title: string;
    organization: string;
    startDate: null;
    endDate: null;
    isPrimary: false;
    isInterim: false;
    externalId: string;
    source: string;
  }[] = [];
  for (const r of rows) {
    if (!knownCwids.has(r.cwid)) {
      skippedUnknownCwid += 1;
      continue;
    }
    const key = `${r.cwid}|${r.title.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    incoming.push({
      cwid: r.cwid,
      title: r.title,
      organization: NYP_ORG_DISPLAY,
      startDate: null,
      endDate: null,
      isPrimary: false,
      isInterim: false,
      // Stable, recomputable ID — same input produces the same row across runs.
      externalId: `ED-NYP-${r.cwid}-${r.title.replace(/[^A-Za-z0-9]+/g, "_")}`,
      source: NYP_APPOINTMENT_SOURCE,
    });
  }

  // Issue #352 — reconcile by externalId instead of delete-and-recreate so NYP
  // rows keep their uuid PK across runs (ADR-005). The (cwid, lowercased-title)
  // dedupe above still runs first, so the classifier sees a clean key set.
  const existing = await db.write.appointment.findMany({
    where: { source: NYP_APPOINTMENT_SOURCE },
    select: {
      externalId: true, cwid: true, title: true, organization: true,
      startDate: true, endDate: true, isPrimary: true, isInterim: true,
      source: true,
    },
  });
  const plan = classifyByExternalId({
    incoming,
    existing,
    contentKey: appointmentContentKey,
  });
  if (plan.toCreate.length > 0) {
    await db.write.appointment.createMany({ data: plan.toCreate });
  }
  for (const a of plan.toUpdate) {
    await db.write.appointment.update({
      where: { externalId: a.externalId },
      data: { ...a, lastRefreshedAt: new Date() },
    });
  }
  let tombstoned = 0;
  if (plan.staleExternalIds.length > 0) {
    tombstoned = (
      await db.write.appointment.deleteMany({
        where: {
          source: NYP_APPOINTMENT_SOURCE,
          externalId: { in: plan.staleExternalIds },
        },
      })
    ).count;
  }
  return {
    written: incoming.length,
    created: plan.toCreate.length,
    updated: plan.toUpdate.length,
    tombstoned,
    skippedUnknownCwid,
  };
}

async function main() {
  const start = new Date();
  const run = await db.write.etlRun.create({
    data: { source: "ED", status: "running" },
  });

  try {
    console.log("Connecting to ED LDAP...");
    const client = await openLdap();

    console.log("Fetching active academic faculty (this can take a moment)...");
    const facultyEntries = await fetchActiveFaculty(client);
    console.log(`ED returned ${facultyEntries.length} active academic entries.`);
    // The bind DN can be silently scoped (ACL change, filter/base-DN drift) so
    // the search SUCCEEDS with a truncated set; unguarded, that soft-deletes
    // every missing scholar below. Current active feed is ~8,900 entries.
    assertSourceVolume("ed:faculty", { incoming: facultyEntries.length, floor: 5000 });

    // Phase 2: doctoral students live under ou=students, not ou=people, so the
    // active-faculty filter excludes them. Pull them as a second branch and
    // merge before the upsert. Eligibility-carve consumers depend on this.
    let studentEntries: Awaited<ReturnType<typeof fetchDoctoralStudents>> = [];
    try {
      console.log("Fetching PhD and MD students from ou=students...");
      studentEntries = await fetchDoctoralStudents(client);
      console.log(`ED returned ${studentEntries.length} doctoral students.`);
    } catch (err) {
      console.warn(
        `Doctoral student fetch skipped (ou=students unavailable): ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    console.log("Fetching active faculty appointments from ou=faculty SOR...");
    const facultyAppointments = await fetchActiveFacultyAppointments(client);
    console.log(`ED returned ${facultyAppointments.length} active faculty appointment rows.`);
    // A truncated appointment feed (same silent-ACL failure mode) would wipe
    // each scholar's ED appointment rows via the refreshEdAppointments stale
    // pass and clear department chairs. Nearly every faculty entry carries at
    // least one appointment row, so well under half the faculty count means a
    // truncated read.
    assertSourceVolume("ed:appointments", {
      incoming: facultyAppointments.length,
      floor: Math.floor(facultyEntries.length / 2),
    });
    const appointmentsByCwid = new Map<string, EdFacultyAppointment[]>();
    for (const a of facultyAppointments) {
      const arr = appointmentsByCwid.get(a.cwid) ?? [];
      arr.push(a);
      appointmentsByCwid.set(a.cwid, arr);
    }

    // #2206 — faculty degree fallback from the faculty SOR parent records.
    // Best-effort: a failure leaves the map empty and postnominal falls back
    // to the people-branch value alone (the pre-#2206 behaviour).
    let facultySorDegrees = new Map<string, string>();
    try {
      facultySorDegrees = await fetchFacultySorDegrees(client);
      console.log(`ED returned ${facultySorDegrees.size} faculty SOR degree strings.`);
    } catch (err) {
      console.warn(
        `Faculty SOR degree fetch skipped: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    // Issue #1323 — historical (faculty:expired) appointments. Best-effort:
    // a fetch failure must NOT abort the ETL, and an empty result from a failed
    // fetch is NOT the same as "no historical rows exist", so we only reconcile
    // when the fetch actually succeeded (a wipe-on-failure would delete every
    // curator-revealed historical row). Deliberately NOT merged into
    // appointmentsByCwid: historical rows must not feed active-faculty rollups
    // (division/dept membership, primary-appointment dept/div resolution).
    console.log("Fetching historical (faculty:expired) faculty appointments from ou=faculty SOR...");
    let historicalAppointments: EdFacultyAppointment[] = [];
    let historicalFetchSucceeded = false;
    try {
      historicalAppointments = await fetchHistoricalFacultyAppointments(client);
      historicalFetchSucceeded = true;
      console.log(`ED returned ${historicalAppointments.length} historical faculty appointment rows.`);
    } catch (err) {
      console.warn(
        `Historical faculty appointment fetch skipped (ou=faculty,ou=sors unavailable): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    const historicalByCwid = new Map<string, EdFacultyAppointment[]>();
    for (const a of historicalAppointments) {
      const arr = historicalByCwid.get(a.cwid) ?? [];
      arr.push(a);
      historicalByCwid.set(a.cwid, arr);
    }
    // A SUCCESSFUL fetch returning zero rows gets the same treatment as a
    // failed fetch (mirrors nypFetchSucceeded below): the historical SOR
    // always has rows, so 0-with-success is a suspected truncated/misscoped
    // read, and reconciling per-scholar against an empty incoming set would
    // tombstone every ED-HISTORICAL appointment (including curator reveals).
    const historicalReconcileEligible = shouldReconcileHistoricalAppointments(
      historicalFetchSucceeded,
      historicalAppointments.length,
    );
    if (historicalFetchSucceeded && !historicalReconcileEligible) {
      console.warn(
        "[ED] Historical appointment refresh skipped — fetch succeeded but returned 0 rows (suspected truncated read); existing rows retained",
      );
    }
    // former_faculty_role — every CWID whose expired SOR records still say
    // professor / fellow / postdoc, one row per CWID with professor winning, for
    // the mentee-suggestion builder (sources task def, no LDAP). Same gate as
    // the per-scholar reconcile: a failed or empty fetch leaves the table.
    if (historicalReconcileEligible) {
      const byCwid = new Map<string, { cwid: string; role: string; title: string }>();
      for (const a of historicalAppointments) {
        const role = formerFacultyRole(a.title);
        if (!role) continue;
        const prev = byCwid.get(a.cwid);
        if (!prev || (role === "professor" && prev.role !== "professor")) {
          byCwid.set(a.cwid, { cwid: a.cwid, role, title: a.title });
        }
      }
      const rows = [...byCwid.values()];
      await db.write.$transaction(
        async (tx) => {
          await tx.formerFacultyRole.deleteMany({});
          for (let i = 0; i < rows.length; i += 1000) {
            await tx.formerFacultyRole.createMany({ data: rows.slice(i, i + 1000) });
          }
        },
        { timeout: 120_000, maxWait: 10_000 },
      );
      console.log(`former_faculty_role rewritten: ${rows.length} CWIDs.`);
    }

    // wcm_appointment — current and past appointments, every year, for unit
    // reports and the ORCID queue (people who have left). Best-effort like the
    // historical fetch above: on a failed or short read the old rows stay.
    try {
      const n = await refreshWcmAppointments(client, db.write);
      console.log(`wcm_appointment rewritten: ${n} appointments.`);
    } catch (err) {
      console.error(
        `[ED] wcm_appointment NOT refreshed, old rows kept: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    // Phase 4 — employee SOR for the manager graph. Used by:
    //   - postdoc mentor lookup (issue #5)
    //   - division-chief detection (issue #16, Path B)
    // Best-effort: a fetch failure should not abort the whole ETL — chief
    // detection still runs (it just skips Path B with an empty employee
    // map), and the `field_override(leaderCwid)` precedence consult still
    // applies regardless (#2560).
    console.log("Fetching active employee SOR records from ou=employees SOR...");
    let employeeRecords: Awaited<ReturnType<typeof fetchActiveEmployeeRecords>> = [];
    // Tracked separately from `employeeRecords.length` so a swallowed fetch
    // failure (empty map) doesn't drive the mentor pass / chief clearing below
    // to mass-null previously detected values — mirrors nypFetchSucceeded.
    let employeeFetchSucceeded = false;
    try {
      employeeRecords = await fetchActiveEmployeeRecords(client);
      employeeFetchSucceeded = true;
      console.log(`ED returned ${employeeRecords.length} active employee SOR records.`);
    } catch (err) {
      console.warn(
        `Employee SOR fetch skipped (ou=employees,ou=sors unavailable): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    const employeeByCwid = collapseEmployeeRecordsByCwid(employeeRecords);
    const managerByCwid = new Map<string, string | null>();
    for (const [cwid, rec] of employeeByCwid) {
      managerByCwid.set(cwid, rec.managerCwid);
    }

    // Issue #162 — NYP affiliate titles. Best-effort: a missing base DN
    // (e.g. staging environments without the NYP branch) shouldn't fail
    // the whole ETL. Persisted after the soft-delete pass below so the
    // known-cwid filter sees the final active scholar set. We track whether
    // the fetch actually ran so a connection failure doesn't wipe the table
    // on the next refresh (an empty result from a failed fetch is NOT the
    // same as "no NYP affiliates exist").
    console.log("Fetching active NYP affiliate titles from ou=nyp affiliates SOR...");
    let nypAffiliateRows: Awaited<ReturnType<typeof fetchActiveNypAffiliates>> = [];
    let nypFetchSucceeded = false;
    try {
      nypAffiliateRows = await fetchActiveNypAffiliates(client);
      nypFetchSucceeded = true;
      console.log(`ED returned ${nypAffiliateRows.length} active NYP affiliate title rows.`);
    } catch (err) {
      console.warn(
        `NYP affiliates fetch skipped (ou=nyp affiliates,ou=sors unavailable): ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    await client.unbind();

    // Both feeds can return the same person, and the later entry wins the
    // scholar row. An MD student record must not turn someone the academic
    // feed already returns (a postdoc finishing an MD) into a hidden student.
    // ponytail: PhD records keep their long-standing last-wins behaviour.
    const academicCwids = new Set(facultyEntries.map((f) => f.cwid));
    const allEntries = [
      ...facultyEntries,
      ...studentEntries.filter((s) => s.degreeCode === "PHD" || !academicCwids.has(s.cwid)),
    ];

    // Sort by CWID for deterministic collision ordering.
    allEntries.sort((a, b) => a.cwid.localeCompare(b.cwid));

    // #2206 — postnominal coverage, so the run log shows which source fed it.
    // ASMS fallback for entries ED sends no degree for. Best-effort: a failure
    // leaves the map empty, i.e. the pre-fallback behaviour. Education rows come
    // from the ASMS step, so a brand-new scholar picks this up the night after.
    let asmsDegrees = new Map<string, string>();
    try {
      asmsDegrees = await loadAsmsDefaultPostnominals(db.write);
    } catch (err) {
      console.warn(
        `ASMS degree fallback skipped: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    const edPostnominal = (f: { cwid: string; degree?: string | null }) =>
      resolvePostnominal(f.degree, facultySorDegrees.get(f.cwid), asmsDegrees.get(f.cwid));

    const withEntryDegree = allEntries.filter((f) => f.degree?.trim()).length;
    const withSorOrEntry = allEntries.filter((f) =>
      resolvePostnominal(f.degree, facultySorDegrees.get(f.cwid)),
    ).length;
    const withPostnominal = allEntries.filter((f) => edPostnominal(f)).length;
    console.log(
      `[ED] postnominal: ${withPostnominal}/${allEntries.length} entries ` +
        `(${withEntryDegree} from the entry, ${withSorOrEntry - withEntryDegree} from faculty SOR fallback, ` +
        `${withPostnominal - withSorOrEntry} from ASMS fallback)`,
    );

    // Degree picker — a scholar's pick from their ASMS degrees replaces the ED
    // string in `postnominal`; `directoryPostnominal` always keeps the ED value.
    // A pick that no longer validates against ASMS falls back to ED (logged).
    const degreePicks = isDegreePickerEnabled()
      ? await loadResolvedDegreePicks(db.write)
      : { resolved: new Map<string, string>(), stale: [] as string[] };
    if (isDegreePickerEnabled()) {
      console.log(
        `[ED] degree picks: ${degreePicks.resolved.size} applied` +
          (degreePicks.stale.length > 0
            ? `, ${degreePicks.stale.length} stale (a picked degree left ASMS; ED value used): ${degreePicks.stale.join(", ")}`
            : ""),
      );
    }

    // Existing scholars and slugs from the DB.
    const existing = await db.write.scholar.findMany({
      select: { cwid: true, slug: true, deletedAt: true, createdAt: true, campus: true, status: true },
    });
    const existingByCwid = new Map(existing.map((s) => [s.cwid, s]));
    const existingSlugs = new Set(existing.map((s) => s.slug));

    // #497 §5.2 — cwids whose slug is *pinned* by a FieldOverride(slug) row.
    // A pinned scholar's slug must never be re-minted on a name change
    // (`maybeUpdatedSlug` skips them). Loaded once for the whole run, alongside
    // existingSlugs, so the per-scholar loop does no extra query.
    // #2606 — slug_history old_slug → current owner. A slug another scholar's
    // old URL still redirects from is NOT free, even though no live Scholar
    // holds it; minting it would hijack that redirect. Own history stays
    // reclaimable (matches assertSlugAvailable on the /edit path).
    const slugHistoryOwner = new Map(
      (
        await db.write.slugHistory.findMany({ select: { oldSlug: true, currentCwid: true } })
      ).map((h) => [h.oldSlug, h.currentCwid]),
    );

    const pinnedSlugCwids = new Set(
      (
        await db.write.fieldOverride.findMany({
          where: { entityType: "scholar", fieldName: "slug" },
          select: { entityId: true },
        })
      ).map((o) => o.entityId),
    );

    let created = 0;
    let updated = 0;
    let reactivated = 0;
    const incomingCwids = new Set<string>();

    // Phase 3 — accumulate distinct (deptCode, deptName) and (divCode, deptCode, divName)
    // tuples that feed the Department + Division upsert block. We populate
    // these in a pre-pass over allEntries / appointmentsByCwid so the dept
    // and division rows exist BEFORE any Scholar row references them via
    // FK (otherwise scholar.update fails with P2003 ForeignKeyConstraintViolation).
    const seenDepts = new Map<string, { code: string; name: string }>();
    const seenDivs = new Map<string, { code: string; deptCode: string; name: string }>();

    /**
     * Pick the row whose org-unit codes should drive Scholar.deptCode/divCode.
     *
     * `appts` is already filtered to weillCornellEduStatus=faculty:active by
     * the LDAP search — every row here is an active appointment. We do NOT
     * additionally filter on endDate: many active appointments have a real
     * future end date (e.g. ccole's primary in Medicine ends 2026-06-30,
     * not the 2099 indefinite sentinel that parses to null).
     *
     * Selection precedence:
     *   1. A chair-titled appointment (title starts with "Chair") — dept
     *      chair affiliation is the strongest signal of which dept the
     *      scholar represents, even when LDAP marks a different appointment
     *      as PrimaryEntry=TRUE (e.g. Ronald Crystal's LDAP primary is
     *      Medicine but he chairs Genetic Medicine — defer to GM).
     *   2. The LDAP-flagged primary (`weillCornellEduPrimaryEntry=TRUE`).
     *   3. First active appointment.
     *   null when the scholar has zero active appointments (e.g. PHD
     *   students under ou=students).
     */
    function pickPrimaryActiveAppt(
      appts: EdFacultyAppointment[],
    ): EdFacultyAppointment | null {
      const chair = appts.find((a) => /^Chair/i.test(a.title));
      if (chair) return chair;
      const primary = appts.find((a) => a.isPrimary);
      return primary ?? appts[0] ?? null;
    }

    /** Org-unit names that LDAP returns as the level1 unit but which are
     *  not academic departments — see `lib/non-academic-units.ts`. Scholars
     *  whose primary appointment is in one get null dept_code/div_code, and
     *  the Phase 3 prune deletes the now-empty Department rows. */
    const EXCLUDED_DEPT_NAMES = NON_ACADEMIC_DEPT_NAMES;

    /** Manual rename map: LDAP returns these org-unit names, but the
     *  display should reflect the WCM academic department they roll up
     *  under. The level1 code is preserved (so scholar.deptCode stays
     *  stable) — only the display name + slug change. */
    const DEPT_NAME_OVERRIDES: Record<string, string> = {
      // WCM faculty at HSS are members of the Orthopaedic Surgery dept;
      // HSS is the affiliate hospital, not an academic dept.
      "Hospital for Special Surgery": "Orthopaedic Surgery",
    };

    /** Level2 org-unit names that LDAP returns under academic depts but which
     *  are admin/operational slices, not research divisions. Scholars whose
     *  primary appointment has level2 == one of these get null divCode/divName
     *  (they roll up to the parent dept directly), and no Division row is
     *  created. Mirrors the EXCLUDED_DEPT_NAMES pattern at the dept level —
     *  name-based, no regex, fail-closed: missing one name is one PR; an
     *  overzealous filter silently hides real divisions. */
    const EXCLUDED_DIV_NAMES = new Set<string>([
      "Administration",
      // 99% of "Orthopaedic Surgery" dept faculty also land in this division
      // (LDAP level2, HSS-affiliated) — it adds no information over the dept
      // and reads as a confusing duplicate ("Orthopedic Surgery (HSS)
      // (Orthopaedic Surgery)" on a profile). Confirmed live string via
      // read-only staging probe 2026-08-17; exact match required, see class
      // comment above.
      "Orthopedic Surgery (HSS)",
    ]);

    /** Resolve the (deptCode, divCode, deptName, divName) tuple a single
     *  scholar should land at — same logic the scholar loop uses below. */
    /** The level1 codes the student-program units hold this run. */
    const studentProgramDeptCodes = new Set(
      allEntries.flatMap((f) => resolveStudentProgramUnit(f)?.deptCode ?? []),
    );

    function resolveOrgUnit(f: EdFacultyEntry): ResolvedOrgUnit {
      const studentProgramUnit = resolveStudentProgramUnit(f);
      if (studentProgramUnit) return studentProgramUnit;

      const appts = appointmentsByCwid.get(f.cwid) ?? [];
      const primary = pickPrimaryActiveAppt(appts);
      // `f.primaryDepartment` (the person-entry weillCornellEduPrimaryDepartment)
      // mirrors the employee SOR's org assignment, which can be a lab/center
      // (e.g. "Jedd Wolchok Lab"). When the WOOFA faculty SOR has no active
      // primary row we render `f.orgUnit` (the level1 academic dept on the
      // person entry) or null, NOT the employee-side label.
      const rawDeptName =
        primary?.organization ?? f.orgUnit ?? null;
      const rawDivName = primary?.divName ?? null;
      const rawDivCode = primary?.divCode ?? null;

      // Strip excluded admin-style level2 units (e.g. "Administration") so no
      // Division row is created and the scholar rolls up to the parent dept.
      const isExcludedDiv = !!(rawDivName && EXCLUDED_DIV_NAMES.has(rawDivName));
      const effectiveDivName = isExcludedDiv ? null : rawDivName;
      const effectiveDivCode = isExcludedDiv ? null : rawDivCode;

      // Promote level2 → dept when LDAP nests an academic unit (Library)
      // under a non-academic level1 (ITS). The level2 code becomes the
      // scholar's dept_code; no division on this scholar. Promotion uses
      // the RAW level2 name so an academic unit isn't dropped by the
      // excluded-div filter.
      if (rawDivName && PROMOTE_LEVEL2_TO_DEPT.has(rawDivName) && rawDivCode) {
        return {
          deptCode: rawDivCode,
          divCode: null,
          deptName: rawDivName,
          divName: null,
        };
      }

      if (rawDeptName && EXCLUDED_DEPT_NAMES.has(rawDeptName)) {
        return { deptCode: null, divCode: null, deptName: null, divName: null };
      }

      const deptName = rawDeptName
        ? (DEPT_NAME_OVERRIDES[rawDeptName] ?? rawDeptName)
        : null;

      let deptCode = primary?.deptCode ?? f.deptCode ?? null;
      // A non-student whose code falls back to a student-program unit's code
      // under an academic name (a former MD-PhD student, now a postdoc with a
      // Medicine appointment) must not land in the hidden program unit. Give
      // the pair its own key; the name-based consolidation below then aliases
      // it to that department's canonical code, as it did before the program
      // unit kept a row. ponytail: if no other code carries the name, the
      // suffixed key becomes that department's code.
      if (deptCode && studentProgramDeptCodes.has(deptCode)) {
        if (!deptName) return { deptCode: null, divCode: null, deptName: null, divName: null };
        deptCode = `${deptCode}:${deptName}`.slice(0, 64);
      }

      return {
        deptCode,
        divCode: effectiveDivCode,
        deptName,
        divName: effectiveDivName,
      };
    }

    // Pre-pass: collect every (deptCode, divCode) combination + per-code
    // scholar tally so the Department + Division upserts can run BEFORE the
    // scholar loop creates FK references.
    const deptScholarTally = new Map<string, number>();
    for (const f of allEntries) {
      const { deptCode, divCode, deptName, divName } = resolveOrgUnit(f);
      if (deptCode && !seenDepts.has(deptCode)) {
        seenDepts.set(deptCode, { code: deptCode, name: deptName ?? deptCode });
      }
      if (deptCode) {
        deptScholarTally.set(deptCode, (deptScholarTally.get(deptCode) ?? 0) + 1);
      }
      if (divCode && deptCode && !seenDivs.has(divCode)) {
        seenDivs.set(divCode, {
          code: divCode,
          deptCode,
          name: divName ?? divCode,
        });
      }
    }

    // Consolidation: WCM LDAP returns parallel codes for the same conceptual
    // department (e.g. "Medicine" appears as N1280, N1871, N1460, N1030,
    // N1020, N1876, N1050, N1933 — historical / sub-org-unit codes from
    // expired or fringe appointments that share the dept name). We collapse
    // to the canonical code per name (the one with the most scholars) and
    // remap every aliased code in seenDepts/seenDivs/scholar deptCode.
    const deptAlias = new Map<string, string>();
    {
      const byName = new Map<string, string[]>();
      for (const dept of seenDepts.values()) {
        const key = dept.name.trim().toLowerCase();
        if (!byName.has(key)) byName.set(key, []);
        byName.get(key)!.push(dept.code);
      }
      for (const codes of byName.values()) {
        if (codes.length <= 1) continue;
        const canonical = codes.reduce((best, c) =>
          (deptScholarTally.get(c) ?? 0) > (deptScholarTally.get(best) ?? 0)
            ? c
            : best,
        );
        for (const c of codes) {
          if (c !== canonical) deptAlias.set(c, canonical);
        }
      }
    }
    if (deptAlias.size > 0) {
      console.log(
        `[ED] consolidating ${deptAlias.size} duplicate-name dept codes into canonicals`,
      );
      // Drop aliased dept rows from upsert set.
      for (const aliasedCode of deptAlias.keys()) {
        seenDepts.delete(aliasedCode);
      }
      // Re-point divisions whose parent was an aliased code.
      for (const div of seenDivs.values()) {
        const remap = deptAlias.get(div.deptCode);
        if (remap) div.deptCode = remap;
      }
    }
    function canonicalDeptCode(code: string | null): string | null {
      if (!code) return null;
      return deptAlias.get(code) ?? code;
    }

    // #540 — load the dept/div `field_override` consult once per run. A
    // curated `slug` wins over `deriveSlug`; a curated `leaderCwid` wins
    // over the chair regex / chief detection further below. Two queries.
    const unitOverrides = await loadUnitOverridesForETL(db.write);

    // Upsert dept + division rows now (before scholar updates would
    // FK-reference them). Slug collisions (two distinct codes producing the
    // same name-derived slug — e.g. legacy "1280000000" vs modern "N1280"
    // both → "medicine") are disambiguated by appending the code suffix
    // to whichever row is upserted second. A `field_override(slug)` row
    // bypasses that pipeline — curator intent is final (SPEC § etl/ed
    // precedence consult).
    const usedDeptSlugs = new Set<string>();
    let deptUpsertsPre = 0;
    let deptSlugOverridesApplied = 0;
    for (const dept of seenDepts.values()) {
      const derivedBase = deriveSlug(dept.name) || dept.code.toLowerCase();
      let derived = derivedBase;
      if (!unitOverrides.deptSlugs.has(dept.code) && usedDeptSlugs.has(derived)) {
        derived = `${derived}-${dept.code.toLowerCase().replace(/[^a-z0-9]/g, "")}`;
      }
      const { slug, fromOverride } = resolveUnitSlugForETL(
        dept.code,
        derived,
        unitOverrides.deptSlugs,
      );
      if (fromOverride) deptSlugOverridesApplied += 1;
      usedDeptSlugs.add(slug);
      const seedCategory = DEPARTMENT_CATEGORIES[dept.code] ?? "clinical";
      const seedNames = DEPARTMENT_NAMES[dept.code];
      await db.write.department.upsert({
        where: { code: dept.code },
        create: {
          code: dept.code,
          name: dept.name,
          slug,
          category: seedCategory,
          officialName: seedNames?.officialName ?? null,
          compactName: seedNames?.compactName ?? null,
          source: "ED",
          refreshedAt: new Date(),
        },
        update: {
          // INTENTIONALLY does NOT update `category`, `officialName`, or
          // `compactName` — manual reclassification and curated display names
          // (lib/department-names.ts; existing rows aligned by the 2026-06-12
          // comms backfill) stick across ETL refreshes. The seed maps only
          // seed NEW rows on CREATE.
          name: dept.name,
          slug,
          refreshedAt: new Date(),
        },
      });
      deptUpsertsPre += 1;
    }
    const usedDivSlugs = new Set<string>();
    let divUpsertsPre = 0;
    let divSlugOverridesApplied = 0;
    for (const div of seenDivs.values()) {
      const derivedBase = deriveSlug(div.name) || div.code.toLowerCase();
      let derived = derivedBase;
      if (!unitOverrides.divSlugs.has(div.code) && usedDivSlugs.has(derived)) {
        derived = `${derived}-${div.code.toLowerCase().replace(/[^a-z0-9]/g, "")}`;
      }
      const { slug, fromOverride } = resolveUnitSlugForETL(
        div.code,
        derived,
        unitOverrides.divSlugs,
      );
      if (fromOverride) divSlugOverridesApplied += 1;
      usedDivSlugs.add(slug);
      await db.write.division.upsert({
        where: { code: div.code },
        create: {
          code: div.code,
          deptCode: div.deptCode,
          name: div.name,
          slug,
          source: "ED",
          refreshedAt: new Date(),
        },
        update: {
          deptCode: div.deptCode,
          name: div.name,
          slug,
          refreshedAt: new Date(),
        },
      });
      divUpsertsPre += 1;
    }
    console.log(
      `[ED] pre-upserted ${deptUpsertsPre} departments, ${divUpsertsPre} divisions ` +
        `(slug overrides applied: ${deptSlugOverridesApplied} dept, ${divSlugOverridesApplied} div)`,
    );

    for (const f of allEntries) {
      incomingCwids.add(f.cwid);
      const existingScholar = existingByCwid.get(f.cwid);
      const roleCategory = deriveRoleCategory(f);
      const ithaca = ithacaRowAction(existingScholar, roleCategory);
      if (ithaca === "leave") continue;
      const claimsIthacaRow = ithaca === "claim";

      // SOR is authoritative for dept + division (probe 2026-05-06: only the
      // SOR child role records carry `weillCornellEduOrgUnit;level2` for the
      // division name + code). Same resolution as the pre-pass above, then
      // remap through the duplicate-name dept consolidation.
      const resolved = resolveOrgUnit(f);
      const effectiveDeptCode = canonicalDeptCode(resolved.deptCode);
      const effectiveDivCode = resolved.divCode;
      // The legacy `Scholar.primaryDepartment` text column drives the profile
      // sidebar's third line and search-result subtitles. Without this, the
      // unresolved person-entry value (e.g. "Jedd Wolchok Lab" — the employee
      // SOR org assignment) leaks through. Use the same resolved deptName the
      // FK uses, falling back to null when no academic dept is identifiable.
      const primaryDepartmentDisplay = primaryDepartmentDisplayFor(resolved.deptName);

      if (existingScholar) {
        // Update in place; reactivate if soft-deleted.
        const wasDeleted = !!existingScholar.deletedAt;
        await db.write.scholar.update({
          where: { cwid: f.cwid },
          data: {
            preferredName: f.preferredName,
            fullName: f.fullName,
            postnominal:
              degreePicks.resolved.get(f.cwid) ??
              edPostnominal(f),
            directoryPostnominal: edPostnominal(f),
            // `primaryTitle` holds the RESOLVED display title, but the chief /
            // center-head tiers do not exist until the leader assignments are
            // written further down this run. So write the ED value here as a SEED
            // — identical to pre-resolution behaviour — and let
            // `resolveScholarTitles()` at the tail overwrite it. A run that dies
            // before the post-pass therefore degrades to today's titles rather
            // than to a blank subtitle.
            primaryTitle: f.primaryTitle,
            edPrimaryTitle: f.primaryTitle,
            workingTitle: f.workingTitle,
            primaryDepartment: primaryDepartmentDisplay,
            primaryOrgCode: f.primaryOrgCode,
            email: f.email,
            emailVisibility: f.emailVisibility,
            netid: f.netid,
            roleCategory,
            // #1034 — ASMS-authoritative professorial rank from the person-type
            // leaf; read by the Jenzabar GS import to normalize its titles.
            professorialRank: deriveProfessorialRank(f.personTypeCodes),
            ...(wasDeleted ? { deletedAt: null } : {}),
            // The slug re-mints below (an `ithaca-<netid>` slug never matches the name).
            ...(claimsIthacaRow ? { campus: "wcm", status: "active" } : {}),
            // Phase 3 — D-01 / probe 2026-05-06: dept + div sourced from
            // SOR primary active appointment (level1/level2 subtypes).
            deptCode: effectiveDeptCode,
            divCode: effectiveDivCode,
            hasClinicalProfile: inferHasClinicalProfile(f.personTypeCodes),
            // Issue #165 — canonical weillcornell.org clinical profile URL.
            // Always written (even when null) so a scholar whose attribute
            // disappears between runs gets the stale URL cleared.
            clinicalProfileUrl: f.clinicalProfileUrl,
          },
        });
        // Slug is NOT regenerated on update if the name is unchanged, and a
        // slug pinned by a FieldOverride(slug) is never re-minted (#497 §5.2).
        // When the name changed in a slug-affecting way, re-mint: write the old
        // slug to slug_history and set the new one. Done as a separate write
        // (after the profile-fields update) so it shares reconcileScholarSlug
        // with the /api/edit override path rather than duplicating it.
        await maybeUpdatedSlug(
          existingScholar.slug,
          f.preferredName,
          f.cwid,
          existingSlugs,
          pinnedSlugCwids,
          slugHistoryOwner,
        );
        await refreshEdAppointments(f.cwid, appointmentsByCwid.get(f.cwid) ?? []);
        if (historicalReconcileEligible) {
          await refreshHistoricalAppointments(f.cwid, historicalByCwid.get(f.cwid) ?? []);
        }
        if (wasDeleted) reactivated += 1;
        updated += 1;
      } else {
        // New scholar.
        const baseSlug = deriveSlug(f.preferredName) || f.cwid.toLowerCase();
        const slug = nextAvailableSlug(
          baseSlug,
          slugTakenFor(f.cwid, existingSlugs, slugHistoryOwner),
        );
        existingSlugs.add(slug);

        await db.write.scholar.create({
          data: {
            cwid: f.cwid,
            preferredName: f.preferredName,
            fullName: f.fullName,
            postnominal:
              degreePicks.resolved.get(f.cwid) ??
              edPostnominal(f),
            directoryPostnominal: edPostnominal(f),
            // `primaryTitle` holds the RESOLVED display title, but the chief /
            // center-head tiers do not exist until the leader assignments are
            // written further down this run. So write the ED value here as a SEED
            // — identical to pre-resolution behaviour — and let
            // `resolveScholarTitles()` at the tail overwrite it. A run that dies
            // before the post-pass therefore degrades to today's titles rather
            // than to a blank subtitle.
            primaryTitle: f.primaryTitle,
            edPrimaryTitle: f.primaryTitle,
            workingTitle: f.workingTitle,
            primaryDepartment: primaryDepartmentDisplay,
            primaryOrgCode: f.primaryOrgCode,
            email: f.email,
            emailVisibility: f.emailVisibility,
            netid: f.netid,
            slug,
            roleCategory,
            // #1034 — ASMS-authoritative professorial rank from the person-type
            // leaf; read by the Jenzabar GS import to normalize its titles.
            professorialRank: deriveProfessorialRank(f.personTypeCodes),
            // Phase 3 — D-01 / probe 2026-05-06: dept + div sourced from SOR.
            deptCode: effectiveDeptCode,
            divCode: effectiveDivCode,
            hasClinicalProfile: inferHasClinicalProfile(f.personTypeCodes),
            // Issue #165 — canonical weillcornell.org clinical profile URL.
            clinicalProfileUrl: f.clinicalProfileUrl,
            // Appointments are populated by refreshEdAppointments below — one
            // row per LDAP `title` value. ED LDAP only returns current-state
            // titles (no historical appointments), so every row written here
            // has endDate=null / isActive=true.
          },
        });
        await refreshEdAppointments(f.cwid, appointmentsByCwid.get(f.cwid) ?? []);
        if (historicalReconcileEligible) {
          await refreshHistoricalAppointments(f.cwid, historicalByCwid.get(f.cwid) ?? []);
        }
        created += 1;
      }

      // Dept + division rows already upserted in the pre-pass above.
    }

    // Soft-delete: scholars in DB but not in ED this run.
    const wcmRows = existing.filter((s) => s.campus === "wcm");
    const departed = departedWcmScholars(existing, incomingCwids);
    // Normal nightly departures are a handful; hundreds at once means a
    // truncated feed (this also catches a swallowed doctoral-student fetch
    // failure, which would otherwise tombstone every PhD student). Bypass via
    // ETL_GUARD_BYPASS for a genuine bulk offboarding.
    assertPruneVolume("ed:scholar-soft-delete", {
      pruning: departed.length,
      of: wcmRows.filter((s) => !s.deletedAt).length,
      maxPct: 2,
    });
    let softDeleted = 0;
    for (const s of departed) {
      await db.write.scholar.update({
        where: { cwid: s.cwid },
        data: { deletedAt: new Date() },
      });
      softDeleted += 1;
    }

    // Alumni (`affiliate_alumni`) are a hidden identity class like doctoral
    // students: present in ED but never surfaced. They ARE in the run (so the
    // departed pass above doesn't catch them) — soft-delete by role so every
    // `deletedAt`-keyed hide site (people index `PEOPLE_INDEX_WHERE`, author
    // chips, profile route) drops them. Their publications are retained via the
    // #718 alumni keep-rule. Runs after the upsert/reactivation pass, so it is
    // idempotent (an alum reactivated on reappearance is re-hidden here); a
    // genuine role change away from alumnus stops matching and stays active.
    const alumniHidden = await db.write.scholar.updateMany({
      where: { roleCategory: "affiliate_alumni", deletedAt: null },
      data: { deletedAt: new Date() },
    });
    if (alumniHidden.count > 0) {
      console.log(`ED ETL: soft-hid ${alumniHidden.count} affiliate_alumni scholar(s)`);
    }

    // Issue #162 — NYP affiliate titles. Run after soft-delete so the
    // known-cwid filter reflects the post-run active scholar set; this
    // way we don't attach NYP rows to soft-deleted scholars. Skip the
    // refresh entirely if the fetch failed — otherwise we'd wipe the
    // existing NYP rows when LDAP is transiently unreachable. A SUCCESSFUL
    // fetch returning zero rows gets the same treatment: the NYP SOR always
    // has affiliates, so 0-with-success is a truncated/misscoped read, and
    // the global delete+insert below would wipe every ED-NYP appointment
    // (audit PR-3).
    if (nypFetchSucceeded && nypAffiliateRows.length === 0) {
      console.warn(
        "[ED] NYP affiliate refresh skipped — fetch succeeded but returned 0 rows (suspected truncated read); existing rows retained",
      );
    }
    if (nypFetchSucceeded && nypAffiliateRows.length > 0) {
      const activeCwids = new Set(
        (
          await db.write.scholar.findMany({
            where: { deletedAt: null, status: "active" },
            select: { cwid: true },
          })
        ).map((s) => s.cwid.toLowerCase()),
      );
      const nypResult = await refreshNypAffiliateAppointments(
        nypAffiliateRows,
        activeCwids,
      );
      console.log(
        `[ED] NYP affiliate titles: ${nypResult.written} appointment row(s) ` +
          `(+${nypResult.created} ~${nypResult.updated} -${nypResult.tombstoned}; ` +
          `skipped ${nypResult.skippedUnknownCwid} for unknown CWID)`,
      );
    } else {
      console.log(`[ED] NYP affiliate titles: refresh skipped (fetch failed)`);
    }

    console.log(
      `[ED] upserted ${deptUpsertsPre} departments (pre-pass), ${divUpsertsPre} divisions`,
    );

    // Phase 3 — D-03 chair identification per department.
    //
    // Match `Chair of {dept name}` as a standalone phrase anywhere in the
    // appointment title. Covers:
    //   - direct:    "Chair of Medicine"
    //   - prefixed:  "Chair of Medicine, Affiliate Hospital"
    //   - endowed:   "Sanford I. Weill Chair of Medicine"
    //   - acting:    "Acting Chair of Cell and Developmental Biology"
    // Excludes vice / associate / deputy / assistant chairs explicitly —
    // those carry "Chair of X" too but are not the dept chair.
    //
    // Issue #58 — administrative depts (Library) are led by a Director, not
    // a Chair. For dept.category === "administrative" we additionally match
    // "Director of {name}" with the same shape. Restricting the director
    // path to admin depts avoids accidentally picking up center directors
    // as dept leaders for clinical / basic / mixed departments.
    //
    // Crucially, we do NOT restrict to scholars whose `deptCode = dept.code`:
    // a scholar's primary dept is sometimes Medicine while their chair role
    // is in a different unit (e.g. Crystal — primary Medicine, "Chair of
    // Genetic Medicine"). Title-based matching attributes the role to the
    // right dept regardless of where LDAP marks the scholar's primary
    // appointment.
    //
    // Tiebreak on isPrimary DESC then startDate DESC.
    const chairTitleVariants = new Set<string>();
    let chairAssignments = 0;
    let deptLeaderOverridesApplied = 0;
    // Two-pass so the active-member guard is ONE batched LDAP lookup: pass 1
    // resolves overrides (written immediately — a curator pin is authoritative,
    // not ED-sourced) and collects the title-matched candidates; pass 2 guards
    // the candidates against `weillCornellEduActiveMember` and writes.
    const chairCandidates: Array<{
      deptCode: string;
      cwid: string;
      title: string;
      roleKey: string;
      otherRoleKey: string;
    }> = [];
    const chairDeptsToClear: string[] = [];
    for (const dept of seenDepts.values()) {
      // A student-program unit is not an academic department: no chair is
      // detected or written for it, as when it had no Department row.
      if (NON_ACADEMIC_DEPT_NAMES.has(dept.name)) continue;
      // Look up category so we know whether to match "Chair of X" or
      // "Director of X". Falls back to "clinical" for depts the seed file
      // doesn't know about; same default the upsert step uses. Moved ahead
      // of the override check below (#2542 Phase D) — the dual-write needs
      // the chair/director role key on BOTH branches, not just detection.
      const persisted = await db.write.department.findUnique({
        where: { code: dept.code },
        select: { category: true },
      });
      const category = persisted?.category ?? "clinical";
      const roleKey = departmentLeaderRoleKey(category);
      const otherRoleKey =
        roleKey === DEPARTMENT_CHAIR_ROLE_KEY
          ? DEPARTMENT_DIRECTOR_ROLE_KEY
          : DEPARTMENT_CHAIR_ROLE_KEY;
      // #540 — a `field_override(department, code, 'leaderCwid')` row wins
      // outright. Non-empty value writes the curated CWID; `""` writes null
      // (explicit vacancy — three-state, do NOT fall through to regex).
      const leaderOverride = resolveUnitLeaderForETL(
        dept.code,
        unitOverrides.deptLeaders,
      );
      if (leaderOverride.applied) {
        // #2542 contract A — `OrgUnitRoleAssignment` is now the sole leader
        // store; the `chairCwid` column write retired with the dual-write.
        await writeUnitLeaderAssignment(db.write, {
          entityType: "department",
          entityId: dept.code,
          roleKey,
          otherRoleKey,
          cwid: leaderOverride.cwid,
        });
        deptLeaderOverridesApplied += 1;
        if (leaderOverride.cwid) chairAssignments += 1;
        continue;
      }
      // #2542 Phase D — repointed onto `departmentLeaderRoleKey`'s `roleKey`
      // (computed above) rather than re-deriving chair-vs-director from
      // `category` a second time here. The display word is the capitalized
      // vocabulary key — `DEPARTMENT_CHAIR_ROLE_KEY`/`DEPARTMENT_DIRECTOR_ROLE_KEY`
      // are literally the lowercase English words "chair"/"director".
      const leaderWord = roleKey === DEPARTMENT_DIRECTOR_ROLE_KEY ? "Director" : "Chair";
      const expected = `${leaderWord} of ${dept.name}`;
      const exclusions: { title: { contains: string } }[] = [];
      if (leaderWord === "Chair") {
        exclusions.push(
          { title: { contains: "Vice Chair" } },
          { title: { contains: "Vice-Chair" } },
          { title: { contains: "Associate Chair" } },
          { title: { contains: "Deputy Chair" } },
          { title: { contains: "Assistant Chair" } },
        );
      } else {
        // Director path — same shape; exclude vice/deputy/etc directors so
        // we land on the principal Director appointment.
        exclusions.push(
          { title: { contains: "Vice Director" } },
          { title: { contains: "Associate Director" } },
          { title: { contains: "Deputy Director" } },
          { title: { contains: "Assistant Director" } },
        );
      }
      const candidate = await db.write.appointment.findFirst({
        where: {
          scholar: { deletedAt: null, status: "active" },
          OR: [
            { title: expected },                              // exact
            { title: { startsWith: `${expected} ` } },        // "<L> of X ..."
            { title: { startsWith: `${expected},` } },        // "<L> of X, ..."
            { title: { endsWith: ` ${expected}` } },          // "... <L> of X" (endowed / acting)
            { title: { contains: ` ${expected} ` } },         // "... <L> of X ..."
            { title: { contains: ` ${expected},` } },         // "... <L> of X, ..."
          ],
          NOT: exclusions,
          endDate: null,
        },
        orderBy: [{ isPrimary: "desc" }, { startDate: "desc" }],
        select: { cwid: true, title: true },
      });
      if (candidate) {
        chairCandidates.push({
          deptCode: dept.code,
          cwid: candidate.cwid,
          title: candidate.title,
          roleKey,
          otherRoleKey,
        });
      } else {
        // Always clear stale assignments — if no candidate matches this run the
        // dept gets chair_cwid=null instead of keeping a prior run's scholar.
        chairDeptsToClear.push(dept.code);
      }
    }

    // Active-member guard (pass 2). ED keeps a "Chair of X" title on an expired
    // person, so a title-matched candidate whose person is
    // `weillCornellEduActiveMember != TRUE` is stale — drop it so the upsert
    // self-clears. Fail-open on an LDAP error of the guard lookup: retain the
    // candidate unchanged rather than mass-clear every chair on a transient blip.
    let chairActive = new Map<string, boolean>();
    let chairGuardApplied = false;
    let chairGuardDropped = 0;
    if (chairCandidates.length > 0) {
      try {
        const guardClient = await openLdap();
        try {
          chairActive = await fetchActiveMembersByCwid(
            guardClient,
            chairCandidates.map((c) => c.cwid),
          );
          chairGuardApplied = true;
        } finally {
          await guardClient.unbind().catch(() => {});
        }
      } catch (err) {
        console.warn(
          `[ED] chair active-member guard skipped (LDAP unavailable) — chairs retained unguarded this run: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    for (const c of chairCandidates) {
      const cwidToWrite = guardActiveLeaderCwid(c.cwid, chairActive, chairGuardApplied);
      // #2542 contract A — a guard drop writes null here, deleting the
      // assignment (writeUnitLeaderAssignment's own vacancy handling).
      await writeUnitLeaderAssignment(db.write, {
        entityType: "department",
        entityId: c.deptCode,
        roleKey: c.roleKey,
        otherRoleKey: c.otherRoleKey,
        cwid: cwidToWrite,
      });
      if (cwidToWrite) {
        chairTitleVariants.add(c.title);
        chairAssignments += 1;
      } else {
        chairGuardDropped += 1;
      }
    }
    for (const deptCode of chairDeptsToClear) {
      // #2542 contract A — no candidate this run: delete BOTH leadership keys'
      // assignment rows. Category at clear time isn't tracked through this
      // array, and deleting a role the dept never held is a no-op, so
      // clearing both is simpler than re-deriving which one applied.
      await writeUnitLeaderAssignment(db.write, {
        entityType: "department",
        entityId: deptCode,
        roleKey: DEPARTMENT_CHAIR_ROLE_KEY,
        otherRoleKey: DEPARTMENT_DIRECTOR_ROLE_KEY,
        cwid: null,
      });
    }
    console.log(
      `[ED] assigned leaders to ${chairAssignments}/${seenDepts.size} departments ` +
        `(field_override consult: ${deptLeaderOverridesApplied} dept rows wrote from override; ` +
        `active-member guard dropped ${chairGuardDropped} inactive chair candidate(s))`,
    );
    console.log(`[ED] distinct leader-title variants observed:`, [...chairTitleVariants]);

    // Issue #58 — admin-dept leader overrides. The chair/director regex above
    // only fires when the SOR appointment title carries "Director of {dept}".
    // For admin depts where the SOR title is something else (e.g. "Librarian"
    // for tew2004 in Library), apply a hand-curated CWID. The override only
    // runs for depts whose detection pass returned null, so once the upstream
    // SOR title is corrected the override quietly drops out.
    const ADMIN_DEPT_LEADER_OVERRIDES: Record<string, string> = {
      N1932: "tew2004", // Library — Terrie Rose Wheeler, "Director of Library"
    };
    let adminOverridesApplied = 0;
    for (const [code, cwid] of Object.entries(ADMIN_DEPT_LEADER_OVERRIDES)) {
      // #540 — a `field_override(leaderCwid)` row beats this hardcoded
      // fallback in either direction. A non-empty override already wrote an
      // assignment above (caught by the existing-assignment check below); an
      // empty override wrote null as an explicit vacancy and MUST NOT be
      // silently re-filled here (that would defeat the three-state model).
      if (unitOverrides.deptLeaders.has(code)) continue;
      const dept = await db.write.department.findUnique({
        where: { code },
        select: { code: true, category: true },
      });
      if (!dept || dept.category !== "administrative") continue;
      // #2542 contract A — `OrgUnitRoleAssignment` is the sole leader store;
      // skip if this dept already holds either leadership key.
      const existingLeader = await db.write.orgUnitRoleAssignment.findFirst({
        where: {
          entityType: "department",
          entityId: code,
          roleKey: { in: [DEPARTMENT_CHAIR_ROLE_KEY, DEPARTMENT_DIRECTOR_ROLE_KEY] },
        },
        select: { cwid: true },
      });
      if (existingLeader) continue;
      const scholar = await db.write.scholar.findUnique({
        where: { cwid },
        select: { cwid: true, deletedAt: true, status: true },
      });
      if (!scholar || scholar.deletedAt || scholar.status !== "active") {
        console.warn(
          `[ED] admin-dept leader override skipped — cwid '${cwid}' not active in scholar table (dept ${code})`,
        );
        continue;
      }
      // #2542 contract A — guarded above to `dept.category === "administrative"`,
      // so the role key is always director here.
      await writeUnitLeaderAssignment(db.write, {
        entityType: "department",
        entityId: code,
        roleKey: DEPARTMENT_DIRECTOR_ROLE_KEY,
        otherRoleKey: DEPARTMENT_CHAIR_ROLE_KEY,
        cwid,
      });
      adminOverridesApplied += 1;
    }
    // Issue #5 — postdoctoral mentor pass. For every active postdoc whose
    // employee-SOR record carries a manager DN, record the manager's CWID on
    // Scholar.postdoctoralMentorCwid — but only if the mentor is also in the
    // scholar table (the self-FK requires it). Run after the main upsert
    // loop so faculty mentors are guaranteed present. Always write — even
    // when the value is null — so a postdoc whose mentor changes (or
    // graduates out) gets the field cleared on the next run.
    //
    // Gated on the employee-SOR fetch actually succeeding: the fetch failure
    // above is swallowed (best-effort), and running this pass against an
    // empty managerByCwid would mass-null every mentor pointer (audit PR-3).
    //
    // Mentor resolution (shared with the issue-#183 pass below): the role
    // record's `manager` DN is the PI for most postdocs, but HR points some
    // at a lab administrator, and the PI then appears only in the level3 org
    // unit name ("Sallie Permar Research"). When the manager isn't a known
    // scholar, resolve that name against active full-time faculty — an
    // unambiguous hit wins, anything else keeps the manager as-is.
    const knownCwids = new Set(
      (
        await db.write.scholar.findMany({
          where: { deletedAt: null, status: "active" },
          select: { cwid: true },
        })
      ).map((s) => s.cwid),
    );
    // ponytail: full_time_faculty only; widen to emeritus if a named lab ever misses.
    const facultyByNameKey = new Map<string, string | null>();
    for (const f of await db.write.scholar.findMany({
      where: { deletedAt: null, status: "active", roleCategory: "full_time_faculty" },
      select: { cwid: true, preferredName: true, fullName: true },
    })) {
      const full = personNameKey(f.fullName).split(" ");
      for (const key of new Set([
        personNameKey(f.preferredName),
        full.join(" "),
        `${full[0]} ${full[full.length - 1]}`,
      ])) {
        if (key.split(" ").length < 2) continue;
        const prev = facultyByNameKey.get(key);
        // null = ambiguous (two faculty share the key) — never resolves.
        facultyByNameKey.set(key, prev === undefined || prev === f.cwid ? f.cwid : null);
      }
    }
    const resolveMentor = (
      managerCwid: string | null,
      labUnitName: string | null,
    ): string | null => {
      if (managerCwid && knownCwids.has(managerCwid)) return managerCwid;
      const key = labPiNameKey(labUnitName);
      return (key && facultyByNameKey.get(key)) || managerCwid;
    };
    if (!employeeFetchSucceeded) {
      console.warn(
        "[ED] postdoctoral mentor pass skipped — employee SOR fetch failed; existing pointers retained",
      );
    } else {
      const postdocs = await db.write.scholar.findMany({
        where: { roleCategory: "postdoc", deletedAt: null, status: "active" },
        select: { cwid: true },
      });
      let mentorAssignments = 0;
      let mentorOrphans = 0;
      let mentorViaLabUnit = 0;
      for (const p of postdocs) {
        const emp = employeeByCwid.get(p.cwid);
        const managerCwid = resolveMentor(emp?.managerCwid ?? null, emp?.labUnitName ?? null);
        if (managerCwid && managerCwid !== emp?.managerCwid) mentorViaLabUnit += 1;
        let nextMentorCwid: string | null = null;
        if (managerCwid && knownCwids.has(managerCwid)) {
          nextMentorCwid = managerCwid;
        } else if (managerCwid) {
          mentorOrphans += 1;
        }
        await db.write.scholar.update({
          where: { cwid: p.cwid },
          data: { postdoctoralMentorCwid: nextMentorCwid },
        });
        if (nextMentorCwid) mentorAssignments += 1;
      }
      // Clear stale mentor pointers on non-postdocs in case roleCategory
      // flipped postdoc → faculty between runs.
      const cleared = await db.write.scholar.updateMany({
        where: {
          NOT: { roleCategory: "postdoc" },
          postdoctoralMentorCwid: { not: null },
        },
        data: { postdoctoralMentorCwid: null },
      });
      console.log(
        `[ED] postdoctoral mentor: ${mentorAssignments} assigned across ${postdocs.length} active postdocs (` +
          `${mentorViaLabUnit} via lab-unit name; ${mentorOrphans} manager DNs not in scholar table; ` +
          `${cleared.count} stale pointers cleared)`,
      );
    }

    // Issue #183 — postdoc mentor↔mentee relationship table for the
    // mentor-side rollup (PI profile's Mentoring section). Unlike the
    // issue-#5 single-FK pass above (which only covers current postdocs),
    // this pulls both active AND expired postdoc role records so alumni
    // postdocs surface on the PI's profile and in the Mentoring activity
    // facet — mirroring the alumni handling of AOC and Jenzabar PhD sources.
    //
    // Best-effort: a fetch failure leaves the existing
    // `postdoc_mentor_relationship` rows in place. The single-FK pass above
    // already cleared / set the active-postdoc side.
    {
      let postdocRoleRecords: EdPostdocEmploymentRecord[] = [];
      // Set when the active+expired fetch returns active rows but ZERO
      // expired rows — the silently-scoped-ACL condition the warning below
      // describes. The tombstone pass must not treat the missing alumni rows
      // as "removed from the SOR" (audit PR-3).
      let postdocFeedLikelyTruncated = false;
      try {
        console.log(
          "Fetching postdoc employment role records (active + expired)...",
        );
        postdocRoleRecords = await fetchAllPostdocEmploymentRecords();
        const fetchedActive = postdocRoleRecords.filter(
          (r) => r.status === "employee:active",
        ).length;
        const fetchedExpired = postdocRoleRecords.filter(
          (r) => r.status === "employee:expired",
        ).length;
        console.log(
          `ED returned ${postdocRoleRecords.length} postdoc role records ` +
            `(${fetchedActive} active, ${fetchedExpired} expired).`,
        );
        // Detect a service-account ACL that's silently scoped to active-only
        // entries. The filter explicitly requests both statuses; if expired
        // rows come back zero while active rows are present, the bind DN
        // probably can't read expired records — alumni postdocs will be
        // missing from the chip surface until ACLs are widened. Warn loudly
        // so this doesn't get masked as "the source just had no alumni".
        if (fetchedActive > 0 && fetchedExpired === 0) {
          postdocFeedLikelyTruncated = true;
          console.warn(
            "[ED] postdoc role-record fetch returned zero expired entries " +
              "despite an active+expired filter. The LDAP bind DN may be " +
              "scoped to employee:active rows only — alumni postdocs will " +
              "not surface. Verify the bind DN's read ACL covers " +
              "weillCornellEduStatus=employee:expired under ou=employees,ou=sors.",
          );
        }
      } catch (err) {
        console.warn(
          `Postdoc role-record fetch skipped: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      if (postdocRoleRecords.length > 0) {
        // Drop rows with no resolvable PI (no manager DN and no named lab
        // unit) — nothing to record. Counted separately for the summary log.
        const withMentor = postdocRoleRecords
          .map((r) => ({ ...r, mentorCwid: resolveMentor(r.managerCwid, r.labUnitName) }))
          .filter((r) => r.mentorCwid);
        const orphanRoleRecords = postdocRoleRecords.length - withMentor.length;

        // Name resolution. Existing Scholar rows provide names for active
        // postdocs (cheap local lookup); alumni get a single LDAP pass
        // against `ou=people` with a narrow attribute list.
        const allMenteeCwids = Array.from(new Set(withMentor.map((r) => r.cwid)));
        const scholarsByCwid = new Map(
          (
            await db.write.scholar.findMany({
              where: { cwid: { in: allMenteeCwids } },
              select: { cwid: true, preferredName: true, fullName: true },
            })
          ).map((s) => [s.cwid, s]),
        );
        const alumniCwids = allMenteeCwids.filter((c) => !scholarsByCwid.has(c));
        let alumniNames = new Map<
          string,
          { firstName: string | null; lastName: string | null }
        >();
        if (alumniCwids.length > 0) {
          try {
            alumniNames = await fetchPersonNamesByCwid(alumniCwids);
          } catch (err) {
            console.warn(
              `Alumni postdoc name lookup skipped: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }

        // The MENTOR side, for report 7: a manager who is not a Scholar (a lab
        // administrator, a departed PI — #2633) otherwise reads as a bare
        // CWID with no department or institution. One ou=people pass with
        // name + primary department + primary-organization code, every
        // mentor CWID (the report prefers the Scholar row when there is one).
        // Best-effort: a failed lookup leaves the stored values untouched.
        let mentorInfo: Awaited<ReturnType<typeof fetchPersonNamesByCwid>> | null = null;
        try {
          mentorInfo = await fetchPersonNamesByCwid(
            Array.from(new Set(withMentor.map((r) => r.mentorCwid!))),
            { org: true },
          );
        } catch (err) {
          console.warn(
            `Postdoc mentor identity lookup skipped: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
        const mentorFields = (cwid: string) => {
          if (!mentorInfo) return {}; // lookup failed: leave the columns as they are
          const m = mentorInfo.get(cwid.toLowerCase());
          return {
            mentorFirstName: m?.firstName ?? null,
            mentorLastName: m?.lastName ?? null,
            mentorDepartment: m?.department ?? null,
            mentorInstitution: m?.organization ?? null,
          };
        };

        // Resolve a (first, last) pair per mentee CWID. Prefer the structured
        // ou=people lookup result; fall back to splitting Scholar.fullName
        // when the LDAP pass missed (e.g. CWID was scrubbed from ou=people).
        const nameByCwid = new Map<
          string,
          { firstName: string | null; lastName: string | null }
        >();
        for (const cwid of allMenteeCwids) {
          const ldap = alumniNames.get(cwid);
          if (ldap) {
            nameByCwid.set(cwid, ldap);
            continue;
          }
          const scholar = scholarsByCwid.get(cwid);
          if (scholar) {
            // Best-effort split of preferredName / fullName. Used only for
            // the chip subtitle's display; mismatched edge cases are fine.
            const parts = (scholar.preferredName || scholar.fullName).trim().split(/\s+/);
            nameByCwid.set(cwid, {
              firstName: parts[0] ?? null,
              lastName: parts.length > 1 ? parts.slice(1).join(" ") : null,
            });
          }
        }

        // Upsert by externalId so the same SORID across reruns stays the
        // same DB row. Active-vs-expired status is rewritten on every run.
        const seenExternalIds = new Set<string>();
        let upserted = 0;
        for (const r of withMentor) {
          const externalId = `ED-POSTDOC-${r.sorId}`;
          seenExternalIds.add(externalId);
          const name = nameByCwid.get(r.cwid);
          await db.write.postdocMentorRelationship.upsert({
            where: { externalId },
            create: {
              externalId,
              mentorCwid: r.mentorCwid!,
              menteeCwid: r.cwid,
              menteeFirstName: name?.firstName ?? null,
              menteeLastName: name?.lastName ?? null,
              startDate: r.startDate,
              endDate: r.endDate,
              title: r.title,
              status: r.status,
              programType: "POSTDOC",
              source: "ED-EMPLOYEE-SOR",
              ...mentorFields(r.mentorCwid!),
            },
            update: {
              mentorCwid: r.mentorCwid!,
              menteeCwid: r.cwid,
              menteeFirstName: name?.firstName ?? null,
              menteeLastName: name?.lastName ?? null,
              startDate: r.startDate,
              endDate: r.endDate,
              title: r.title,
              status: r.status,
              lastRefreshedAt: new Date(),
              ...mentorFields(r.mentorCwid!),
            },
          });
          upserted += 1;
        }

        // Tombstone: any postdoc_mentor_relationship row whose externalId
        // was NOT in this LDAP pass is deleted. Matches the Jenzabar
        // PhD source's "what's in the SOR is canonical" stance — we don't
        // retain rows for roles ED has removed. Skipped when the fetch shows
        // the scoped-ACL truncation signature detected above — deleting the
        // alumni rows then would act on data we know is incomplete.
        const existing = postdocFeedLikelyTruncated
          ? []
          : await db.write.postdocMentorRelationship.findMany({
              select: { externalId: true },
            });
        if (postdocFeedLikelyTruncated) {
          console.warn(
            "[ED] postdoc relationship tombstone skipped — truncated-feed signature detected; stale rows retained",
          );
        }
        const stale = existing
          .map((r) => r.externalId)
          .filter((eid) => !seenExternalIds.has(eid));
        let deleted = 0;
        if (stale.length > 0) {
          const res = await db.write.postdocMentorRelationship.deleteMany({
            where: { externalId: { in: stale } },
          });
          deleted = res.count;
        }

        const activeCount = withMentor.filter(
          (r) => r.status === "employee:active",
        ).length;
        const expiredCount = withMentor.length - activeCount;
        console.log(
          `[ED] postdoc mentees: ${upserted} relationships upserted ` +
            `(${activeCount} active, ${expiredCount} alumni; ` +
            `${withMentor.filter((r) => r.mentorCwid !== r.managerCwid).length} via lab-unit name; ` +
            `${orphanRoleRecords} role records skipped — no manager DN or named lab unit; ` +
            `${alumniCwids.length} alumni names resolved from ou=people; ` +
            `${deleted} stale rows tombstoned)`,
        );
      }
    }

    // Volunteers (and interns, whom ED records as volunteers) → their faculty
    // sponsor / manager, for report 7 (`syncVolunteerMentors`,
    // ./volunteers.ts). Never fatal to the ED run.
    await syncVolunteerMentors({
      db: db.write,
      fetchRecords: fetchAllVolunteerRoleRecords,
      fetchNames: fetchPersonNamesByCwid,
    });

    if (adminOverridesApplied > 0) {
      console.log(
        `[ED] applied ${adminOverridesApplied} admin-dept leader override(s) (issue #58)`,
      );
    }

    // Phase 4 — D-04 division chief detection (issue #16).
    //
    // Path B (manager-graph): for each division, the chief is the faculty
    // member whose employee-SOR `manager` equals the parent department's
    // chair CWID. Disambiguate ties by:
    //   1. reportee count — # of fellow division members whose manager is
    //      this candidate. The chief manages the most people in the division.
    //   2. primary-appointment count in this division — distinguishes a
    //      genuine in-division chief from a cross-appointed member.
    //   3. earliest start date in this division — longest tenure as a
    //      stability proxy.
    //
    // Disable with SCHOLARS_DISABLE_CHIEF_DETECTION=true if the probe
    // (etl/ed/probe-chiefs.ts) shows manager-graph is too noisy at WCM.
    // The `field_override` precedence consult below still runs in both the
    // if- and else-branches, so manual entries always win regardless (the
    // old file-based Path C escape hatch it superseded is retired, #2560).
    const chiefDetectionDisabled =
      process.env.SCHOLARS_DISABLE_CHIEF_DETECTION === "true";

    // Build division → set-of-CWIDs index from active faculty appointments.
    const divisionMembers = new Map<string, Set<string>>();
    for (const a of facultyAppointments) {
      if (!a.divCode) continue;
      const set = divisionMembers.get(a.divCode) ?? new Set<string>();
      set.add(a.cwid);
      divisionMembers.set(a.divCode, set);
    }

    const divisionsForChief = await db.write.division.findMany({
      select: { code: true, deptCode: true },
    });
    const deptChairs = await loadDeptLeaderMap(db.write);

    const chiefVerdictTally: Record<ChiefVerdict, number> = {
      HIGH: 0, MEDIUM: 0, LOW: 0, NONE: 0, GAP: 0,
    };
    let chiefAssignments = 0;
    let divLeaderOverridesApplied = 0;
    let chiefGuardDropped = 0;
    if (!chiefDetectionDisabled && employeeRecords.length > 0) {
      // Two-pass (see the chair loop): overrides write immediately, Path-B
      // detections are collected then guarded against `weillCornellEduActiveMember`
      // in ONE batched LDAP lookup.
      const chiefCandidates: Array<{ divCode: string; cwid: string }> = [];
      const chiefDivsToClear: string[] = [];
      for (const div of divisionsForChief) {
        // #540 — a `field_override(division, code, 'leaderCwid')` row wins
        // over Path B auto-detection. Non-empty -> that CWID; "" ->
        // null (explicit vacancy, no fallback).
        const leaderOverride = resolveUnitLeaderForETL(
          div.code,
          unitOverrides.divLeaders,
        );
        if (leaderOverride.applied) {
          // #2542 contract A — `OrgUnitRoleAssignment` is now the sole leader
          // store; the `chiefCwid` column write retired with the dual-write.
          await writeUnitLeaderAssignment(db.write, {
            entityType: "division",
            entityId: div.code,
            roleKey: DIVISION_CHIEF_ROLE_KEY,
            cwid: leaderOverride.cwid,
          });
          divLeaderOverridesApplied += 1;
          if (leaderOverride.cwid) chiefAssignments += 1;
          continue;
        }
        const parentChair = deptChairs.get(div.deptCode) ?? null;
        const members = Array.from(divisionMembers.get(div.code) ?? []);
        const result = detectDivisionChief({
          divCode: div.code,
          members,
          parentChairCwid: parentChair,
          managerByCwid,
          appointmentsByCwid,
        });
        chiefVerdictTally[result.verdict] += 1;
        // Threshold gate: only HIGH and MEDIUM auto-write the pick.
        // LOW/NONE/GAP all clear to null — a curated `field_override`
        // (via /edit) is the escape hatch for divisions Path B can't
        // decide on. (The old file-based Path C escape hatch is retired,
        // #2560.)
        if (result.valueToWrite) {
          chiefCandidates.push({ divCode: div.code, cwid: result.valueToWrite });
        } else {
          chiefDivsToClear.push(div.code);
        }
      }

      // Active-member guard. ED keeps a chief's appointment/manager graph on an
      // expired person; a detected chief who is not `weillCornellEduActiveMember`
      // TRUE is stale — drop it so the upsert self-clears. Fail-open on an LDAP
      // error: retain the detection unchanged rather than mass-clear.
      let chiefActive = new Map<string, boolean>();
      let chiefGuardApplied = false;
      if (chiefCandidates.length > 0) {
        try {
          const guardClient = await openLdap();
          try {
            chiefActive = await fetchActiveMembersByCwid(
              guardClient,
              chiefCandidates.map((c) => c.cwid),
            );
            chiefGuardApplied = true;
          } finally {
            await guardClient.unbind().catch(() => {});
          }
        } catch (err) {
          console.warn(
            `[ED] chief active-member guard skipped (LDAP unavailable) — chiefs retained unguarded this run: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      for (const c of chiefCandidates) {
        const cwidToWrite = guardActiveLeaderCwid(c.cwid, chiefActive, chiefGuardApplied);
        // #2542 contract A — a guard drop writes null here, deleting the
        // assignment (writeUnitLeaderAssignment's own vacancy handling).
        await writeUnitLeaderAssignment(db.write, {
          entityType: "division",
          entityId: c.divCode,
          roleKey: DIVISION_CHIEF_ROLE_KEY,
          cwid: cwidToWrite,
        });
        if (cwidToWrite) chiefAssignments += 1;
        else chiefGuardDropped += 1;
      }
      for (const divCode of chiefDivsToClear) {
        // #2542 contract A — no candidate this run: delete the assignment row
        // so a vacancy does not keep rendering the prior chief.
        await writeUnitLeaderAssignment(db.write, {
          entityType: "division",
          entityId: divCode,
          roleKey: DIVISION_CHIEF_ROLE_KEY,
          cwid: null,
        });
      }
      console.log(
        `[ED] Path B: assigned chiefs to ${chiefAssignments}/${divisionsForChief.length} divisions ` +
          `(verdicts — HIGH=${chiefVerdictTally.HIGH} MEDIUM=${chiefVerdictTally.MEDIUM} ` +
          `LOW=${chiefVerdictTally.LOW} NONE=${chiefVerdictTally.NONE} GAP=${chiefVerdictTally.GAP}; ` +
          `field_override consult: ${divLeaderOverridesApplied} divisions wrote from override; ` +
          `active-member guard dropped ${chiefGuardDropped} inactive chief candidate(s))`,
      );
    } else {
      console.log(
        `[ED] Path B chief detection skipped (` +
          (chiefDetectionDisabled
            ? "SCHOLARS_DISABLE_CHIEF_DETECTION=true"
            : "no employee SOR data") +
          ")",
      );
      // Even when Path B is skipped, clear stale chief assignments before
      // the override pass writes — keeps the table consistent with intent.
      // #540 — but first apply any `field_override(leaderCwid)` rows so an
      // explicit curator pin / vacancy survives even when Path B is off.
      // Gated on the employee-SOR fetch having actually succeeded with data:
      // a swallowed fetch failure lands in this branch as "no employee SOR
      // data", and blanket-nulling every division chief on a transient LDAP
      // error is a mass-clear, not consistency (audit PR-3).
      //
      // #1511: this else-branch is reached only when chief detection was
      // DISABLED or there were no employee records — so the guard must key on
      // `chiefDetectionDisabled`, not `!chiefDetectionDisabled`. With the
      // negation the condition was unsatisfiable (detection-enabled + records
      // present would have taken the Path B `if`), so disabling chief detection
      // silently stopped clearing stale chiefs and applying leader overrides.
      if (chiefDetectionDisabled && employeeFetchSucceeded && employeeRecords.length > 0) {
        // #2542 contract A — delete every division's chief assignment row
        // before the override pass below re-applies any curator pins.
        await db.write.orgUnitRoleAssignment.deleteMany({
          where: { entityType: "division", roleKey: DIVISION_CHIEF_ROLE_KEY },
        });
        for (const div of divisionsForChief) {
          const leaderOverride = resolveUnitLeaderForETL(
            div.code,
            unitOverrides.divLeaders,
          );
          if (!leaderOverride.applied) continue;
          // #2542 contract A — the bulk clear above already deleted every
          // row, so a null override cwid is a correct create-skip.
          await writeUnitLeaderAssignment(db.write, {
            entityType: "division",
            entityId: div.code,
            roleKey: DIVISION_CHIEF_ROLE_KEY,
            cwid: leaderOverride.cwid,
          });
          divLeaderOverridesApplied += 1;
        }
        if (divLeaderOverridesApplied > 0) {
          console.log(
            `[ED] field_override consult applied to ${divLeaderOverridesApplied} divisions ` +
              `(Path B was off)`,
          );
        }
      }
    }

    // Title resolution (#2719). MUST run here: two of the four tiers
    // (division chief, center head) are the `OrgUnitRoleAssignment` rows the
    // blocks above just finished writing, so resolving any earlier would read
    // last night's leadership. The scholar upsert wrote the ED value as a seed
    // and the raw tiers alongside it; this recomputes the winner for EVERY
    // scholar and updates only where it differs, which is what makes a lost
    // chief role or a cleared override revert without a backfill.
    {
      const derived = isTitleResolutionEnabled();
      const titles = await resolveScholarTitles(db.write, { applyDerivedTiers: derived });
      console.log(
        `[ED] title resolution: scanned ${titles.scanned}, updated ${titles.updated} ` +
          `(${Object.entries(titles.byTier)
            .map(([tier, n]) => `${tier}=${n}`)
            .join(", ")})` +
          // Should be 0. Non-zero means active rows the ED feed did not carry
          // this run kept their existing title rather than being blanked.
          (titles.skippedNullResolution > 0
            ? ` — kept ${titles.skippedNullResolution} title(s) no tier could re-derive`
            : "") +
          (derived ? "" : " — SCHOLAR_TITLE_RESOLUTION off, ED tiers only"),
      );
    }

    // Phase 3 — scholarCount refresh.
    //
    // Iterate EVERY dept/division row in the DB (not just those seen this
    // run) so stale rows from prior runs — codes that no scholar resolves
    // to anymore after a picker change — get scholar_count=0 and qualify
    // for the prune step below. Without this, the prior-run counts persist
    // forever and the orphans never get cleaned up.
    const allDepts = await db.write.department.findMany({ select: { code: true } });
    for (const dept of allDepts) {
      const count = await db.write.scholar.count({
        where: { deptCode: dept.code, deletedAt: null, status: "active" },
      });
      await db.write.department.update({
        where: { code: dept.code },
        data: { scholarCount: count },
      });
    }
    const allDivs = await db.write.division.findMany({ select: { code: true } });
    for (const div of allDivs) {
      const count = await db.write.scholar.count({
        where: { divCode: div.code, deletedAt: null, status: "active" },
      });
      await db.write.division.update({
        where: { code: div.code },
        data: { scholarCount: count },
      });
    }

    // Cleanup: remove dept + division rows that no scholar references (these
    // are the codes that got consolidated into canonicals via deptAlias, plus
    // any historical rows from prior runs that are now orphaned).
    if (deptAlias.size > 0) {
      const aliasedCodes = Array.from(deptAlias.keys());
      // Divisions whose parent was aliased had deptCode rewritten in the
      // pre-pass; only the dept rows themselves need deleting.
      const deletedDepts = await db.write.department.deleteMany({
        where: { code: { in: aliasedCodes } },
      });
      console.log(
        `[ED] consolidated ${deletedDepts.count} duplicate-name dept rows`,
      );
    }
    // Belt + suspenders: any dept or division row with zero scholars referencing
    // it after the refresh is dead weight.
    // ponytail: this also prunes a student-program unit (and its `unit_admin`
    // grants go inert) in a run where it has zero active students. Exempt
    // STUDENT_PROGRAM_DEPT_NAMES rows here if a program must outlive an empty term.
    const orphanDepts = await db.write.department.deleteMany({
      where: { scholarCount: 0, source: "ED" },
    });
    const orphanDivs = await db.write.division.deleteMany({
      where: { scholarCount: 0, source: "ED" },
    });
    console.log(
      `[ED] pruned ${orphanDepts.count} empty depts, ${orphanDivs.count} empty divisions`,
    );

    // #3071 — directory namesakes for the grant attribution scorer. Non-fatal:
    // the scorer reads a missing count as "not looked up".
    try {
      const namesakeClient = await openLdap();
      try {
        await refreshWcmNamesakes(namesakeClient);
      } finally {
        await namesakeClient.unbind().catch(() => {});
      }
    } catch (err) {
      console.warn(
        `[ED] #3071 WCM namesakes skipped: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    await db.write.etlRun.update({
      where: { id: run.id },
      data: {
        status: "success",
        completedAt: new Date(),
        rowsProcessed: allEntries.length,
      },
    });

    const elapsed = Math.round((Date.now() - start.getTime()) / 1000);
    console.log(
      `ED ETL complete in ${elapsed}s: created=${created}, updated=${updated}, reactivated=${reactivated}, soft-deleted=${softDeleted}`,
    );
  } catch (err) {
    await db.write.etlRun.update({
      where: { id: run.id },
      data: {
        status: "failed",
        completedAt: new Date(),
        errorMessage: err instanceof Error ? err.message : String(err),
      },
    });
    throw err;
  }
}

/**
 * Re-mint a scholar's slug after a slug-affecting name change — unless the slug
 * is pinned by a `FieldOverride(slug)` (#497 §5.2), in which case it is left
 * untouched. When a re-mint is warranted, the old slug is written to
 * `slug_history` and `Scholar.slug` is set via the shared `reconcileScholarSlug`
 * helper (the same primitive the `/api/edit` override path uses), then the
 * in-memory `existingSlugs` set is updated so later scholars in this run resolve
 * collisions against the new value.
 *
 * Side-effecting (writes the DB) and returns nothing — the slug is no longer
 * folded into the caller's `scholar.update` payload; `reconcileScholarSlug` does
 * its own `scholar.update`.
 */
/**
 * A Cornell Ithaca row (etl/ithaca-roster) under an ED person's cuid. ED claims it:
 * the person is at WCM now, so the row turns WCM and public (same row, ORCID state
 * kept). Except a WCM alumnus, whom ED would only soft-hide again while the roster
 * revives them nightly: they are at Ithaca, so the row stays the roster's.
 */
export function ithacaRowAction(
  existing: { campus: string } | undefined,
  roleCategory: string | null,
): "claim" | "leave" | null {
  if (existing?.campus !== "ithaca") return null;
  return roleCategory === "affiliate_alumni" ? "leave" : "claim";
}

/** Live WCM rows missing from tonight's ED. Ithaca rows are never in ED; etl/ithaca-roster prunes them. */
export function departedWcmScholars<T extends { cwid: string; campus: string; deletedAt: Date | null }>(
  existing: T[],
  incoming: ReadonlySet<string>,
): T[] {
  return existing.filter((s) => s.campus === "wcm" && !s.deletedAt && !incoming.has(s.cwid));
}

export async function maybeUpdatedSlug(
  currentSlug: string,
  newName: string,
  cwid: string,
  existingSlugs: Set<string>,
  pinnedSlugCwids: ReadonlySet<string>,
  slugHistoryOwner: Map<string, string> = new Map(),
): Promise<void> {
  // #497 §5.2 — a pinned slug is authoritative; never re-mint it. The override
  // is the pin; Scholar.slug and slug_history stay exactly as the last set/clear
  // through /api/edit left them.
  if (pinnedSlugCwids.has(cwid)) return;

  const newBase = deriveSlug(newName) || cwid.toLowerCase();
  // If the current slug matches the derived base (or a base-N suffix variant),
  // nothing to do. Otherwise the name changed in a slug-affecting way.
  const base = currentSlug.replace(/-\d+$/, "");
  if (base === newBase) return;

  const newSlug = nextAvailableSlug(
    newBase,
    slugTakenFor(cwid, existingSlugs, slugHistoryOwner),
  );
  if (newSlug === currentSlug) return;

  // Record the old slug in history and set the new one — shared with the
  // /api/edit override write path. Not wrapped in a transaction here because
  // the ED ETL is a single-writer batch (no concurrent slug writer); the helper
  // still fails closed on the Scholar.slug @unique guard.
  await reconcileScholarSlug(db.write, cwid, newSlug);
  existingSlugs.delete(currentSlug);
  existingSlugs.add(newSlug);
  slugHistoryOwner.set(currentSlug, cwid);
}

/**
 * #2606 — slugs `cwid` may not take: any live Scholar.slug, plus any
 * slug_history old_slug that redirects to a DIFFERENT scholar.
 */
export function slugTakenFor(
  cwid: string,
  existingSlugs: ReadonlySet<string>,
  slugHistoryOwner: ReadonlyMap<string, string>,
): Pick<ReadonlySet<string>, "has"> {
  return {
    has: (s) => existingSlugs.has(s) || (slugHistoryOwner.get(s) ?? cwid) !== cwid,
  };
}

// Run the ETL only when this file is executed as a script — never when it is
// imported (a unit test importing `maybeUpdatedSlug` must not trigger a full ED
// sync inside the vitest worker). Mirrors the guard in `etl/search-index/index.ts`.
if (!process.env.VITEST) {
  main()
    .catch((err) => {
      console.error(err);
      process.exit(1);
    })
    .finally(async () => {
      await db.write.$disconnect();
    });
}
