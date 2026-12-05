/**
 * The per-person CSV behind `/edit/orcid-coverage/export/people`: one row for each
 * person the page's department table counts (`OrcidCoverage.people`, produced by the
 * same fold as the table, so the row count equals the table's people total for the
 * same URL). Capped at `DATA_QUALITY_EXPORT_CAP`; over the cap the route refuses
 * rather than truncate (`orcidPeopleCapSentence`, also what the page prints in place
 * of the button).
 *
 * Columns: Name, CWID, Title, Unit, Person type, ORCID iD, Status, How confirmed,
 * Suggested iD, Suggestion strength, Profile URL; then lens columns, each present
 * only when at least one row has a value (NIH-funded, Campus, College, Center
 * program + Membership type, Program + Graduation year). No email column, no COI.
 *
 *  - Status is exactly one of `ORCID_PERSON_STATUS`. "Confirmed here" =
 *    `orcid_confirmed_at` set; "On file, not confirmed" = an iD that is asserted
 *    (`scholar.orcid`, not dismissed) but not confirmed here; "Suggestion waiting" =
 *    no asserted iD and an open pair the ORCID queue would list
 *    (`loadBestOpenSuggestions`); else "None". A dismissed (cwid, iD) pair is not
 *    asserted, as everywhere on the coverage page.
 *  - Suggested iD + strength: the person's best open pair in the ORCID queue, on any
 *    row the queue lists under "To review", so a confirmed or on-file row can carry
 *    a competing suggestion too. Not on an email-confirmed row (outside "To review").
 *  - How confirmed is `scholar.orcid_confirm_method` in words, only for a confirmed
 *    row; the actor column is never printed (a CWID is not a name).
 *  - Profile URL only when the profile is public: an active WCM row whose person
 *    type is publicly displayed. Cornell Ithaca rows have no public profile.
 *  - NIH-funded is "any grant with `nih_ic`", WCM rows only (blank for Ithaca).
 *  - Center program / membership type are the person's current membership in the
 *    center(s) named by the `unit` filter, or else by the viewer's scope.
 *  - Program / graduation year are the active PhD program row (`student_phd_program`),
 *    attached only to enrolled doctoral students.
 *
 * `lib/csv.ts` runs every string cell through its formula-injection guard.
 */
import { DATA_QUALITY_EXPORT_CAP } from "@/lib/api/data-quality";
import { toCsv, type CsvCell } from "@/lib/csv";
import type { PrismaClient } from "@/lib/generated/prisma/client";
import type { DataQualityScope } from "@/lib/edit/data-quality";
import { isEnrolledDoctoralStudent, isPubliclyDisplayed } from "@/lib/eligibility";
import { cornellCollegeName } from "@/lib/institutions";
import {
  decodeUnitValues,
  isCurrentCenterMembership,
  unitCodes,
  utcToday,
} from "@/lib/edit/person-filter";
import {
  CAMPUS_LABELS,
  withoutDismissed,
  type OrcidCoverageParams,
  type OrcidCoverageClient,
} from "@/lib/edit/orcid-coverage";
import { ORCID_QUEUE_BAND_LABEL, type OrcidQueueBand } from "@/lib/edit/orcid-queue";
import { loadBestOpenSuggestions } from "@/lib/edit/orcid-queue.server";
import { profilePath } from "@/lib/profile-url";
import { formatRoleCategory } from "@/lib/role-display";
import { siteBaseUrl } from "@/lib/site-url";

export const ORCID_PERSON_STATUS = [
  "Confirmed here",
  "On file, not confirmed",
  "Suggestion waiting",
  "None",
] as const;
export type OrcidPersonStatus = (typeof ORCID_PERSON_STATUS)[number];

/** The refusal sentence, shared by the route (413 body) and the page (in place of the button). */
export const orcidPeopleCapSentence = (cap: number = DATA_QUALITY_EXPORT_CAP) =>
  `Narrow the filters (limit ${cap} people)`;

/** `scholar.orcid_confirm_method` in words; null for a method not recorded. */
const HOW_CONFIRMED: Record<string, string> = {
  self: "Self (confirmed on profile)",
  proxy: "Proxy on the scholar's profile",
  librarian: "Librarian",
  unit_admin: "Unit administrator",
  email_verified: "Email match",
  authenticated: "Self (ORCID sign-in)",
};

/** Pure: the one status a person's iD facts add up to. `orcid` is the asserted
 *  iD (already null when dismissed). */
export function orcidPersonStatus(
  orcid: string | null,
  confirmedAt: Date | null,
  hasSuggestion: boolean,
): OrcidPersonStatus {
  if (orcid !== null) return confirmedAt !== null ? "Confirmed here" : "On file, not confirmed";
  return hasSuggestion ? "Suggestion waiting" : "None";
}

export type PersonScholar = {
  cwid: string;
  slug: string;
  preferredName: string;
  roleCategory: string | null;
  primaryTitle: string | null;
  primaryDepartment: string | null;
  orcid: string | null;
  orcidConfirmedAt: Date | null;
  orcidConfirmMethod: string | null;
  status: string;
  campus: string;
  collegeCode: string | null;
};

export type PersonFacts = {
  /** The scholar's iD was dismissed (`orcid_dismissal`): not asserted. */
  dismissedOrcid: boolean;
  suggestion?: { orcid: string; band: OrcidQueueBand };
  /** Any NIH-awarded grant; ignored for Cornell Ithaca rows. */
  nih: boolean;
  center?: { programCode: string | null; membershipType: string | null };
  student?: { program: string; gradYear: number | null };
};

export type OrcidPersonRow = {
  name: string;
  cwid: string;
  title: string;
  unit: string;
  personType: string;
  orcid: string;
  status: OrcidPersonStatus;
  how: string;
  suggested: string;
  strength: string;
  profileUrl: string;
  /** Lens values; "" = none for this person. */
  nih: "yes" | "no" | "";
  campus: string;
  college: string;
  centerProgram: string;
  membershipType: string;
  program: string;
  gradYear: string;
};

/** Pure: one scholar and what was read about them → one row. */
export function buildOrcidPersonRow(
  s: PersonScholar,
  f: PersonFacts,
  origin: string = siteBaseUrl(),
): OrcidPersonRow {
  const ithaca = s.campus === "ithaca";
  const orcid = f.dismissedOrcid ? null : s.orcid;
  const status = orcidPersonStatus(orcid, s.orcidConfirmedAt, f.suggestion !== undefined);
  // Any pair the queue still lists for review, also beside a held iD (a competing
  // iD), so the rows with a Suggested iD are the queue's "To review" people. An
  // email-confirmed iD sits outside "To review", as on the queue's tile.
  const emailConfirmed = status === "Confirmed here" && s.orcidConfirmMethod === "email_verified";
  const waiting = emailConfirmed ? undefined : f.suggestion;
  return {
    name: s.preferredName,
    cwid: s.cwid,
    title: s.primaryTitle ?? "",
    unit: s.primaryDepartment ?? "",
    personType: formatRoleCategory(s.roleCategory) ?? s.roleCategory ?? "",
    orcid: orcid ?? "",
    status,
    how: status === "Confirmed here" ? (HOW_CONFIRMED[s.orcidConfirmMethod ?? ""] ?? "") : "",
    suggested: waiting?.orcid ?? "",
    strength: waiting ? ORCID_QUEUE_BAND_LABEL[waiting.band] : "",
    profileUrl:
      s.status === "active" && isPubliclyDisplayed(s.roleCategory)
        ? `${origin.replace(/\/+$/, "")}${profilePath(s.slug)}`
        : "",
    nih: ithaca ? "" : f.nih ? "yes" : "no",
    campus: CAMPUS_LABELS[ithaca ? "ithaca" : "wcm"],
    college: ithaca && s.collegeCode ? cornellCollegeName(s.collegeCode) : "",
    centerProgram: f.center?.programCode ?? "",
    membershipType: f.center?.membershipType
      ? f.center.membershipType[0].toUpperCase() + f.center.membershipType.slice(1)
      : "",
    program: f.student?.program ?? "",
    gradYear: f.student?.gradYear != null ? String(f.student.gradYear) : "",
  };
}

const BASE_HEADERS = [
  "Name",
  "CWID",
  "Title",
  "Unit",
  "Person type",
  "ORCID iD",
  "Status",
  "How confirmed",
  "Suggested iD",
  "Suggestion strength",
  "Profile URL",
] as const;

/** Pure: the CSV. `campusColumn` = `campus=all`; every other lens column appears
 *  only when some row has a value for it. */
export function orcidPeopleCsv(rows: readonly OrcidPersonRow[], campusColumn = false): string {
  const lens: Array<[string, (r: OrcidPersonRow) => string]> = [
    ["NIH-funded", (r) => r.nih],
    ...(campusColumn ? [["Campus", (r: OrcidPersonRow) => r.campus] as [string, (r: OrcidPersonRow) => string]] : []),
    ["College", (r) => r.college],
    ["Center program", (r) => r.centerProgram],
    ["Membership type", (r) => r.membershipType],
    ["Program", (r) => r.program],
    ["Graduation year", (r) => r.gradYear],
  ];
  const shown = lens.filter(([name, get]) => name === "Campus" || rows.some((r) => get(r) !== ""));
  return toCsv(
    [...BASE_HEADERS, ...shown.map(([h]) => h)],
    rows.map((r): CsvCell[] => [
      r.name,
      r.cwid,
      r.title,
      r.unit,
      r.personType,
      r.orcid,
      r.status,
      r.how,
      r.suggested,
      r.strength,
      r.profileUrl,
      ...shown.map(([, get]) => get(r)),
    ]),
  );
}

type PeopleClient = OrcidCoverageClient &
  Pick<
    PrismaClient,
    | "studentPhdProgram"
    | "orcidCandidateEvidence"
    | "orcidPairSeen"
    | "publicationAuthor"
    | "unitAdmin"
  >;

/**
 * The rows for `cwids` (`OrcidCoverage.people`, already scoped and filtered by the
 * loader). Reads only what those people need; `params` / `scope` pick the center
 * whose membership columns apply.
 */
export async function loadOrcidPeopleRows(
  db: PeopleClient,
  cwids: readonly string[],
  params: Pick<OrcidCoverageParams, "units">,
  scope: DataQualityScope,
): Promise<OrcidPersonRow[]> {
  if (cwids.length === 0) return [];
  const list = [...cwids];
  const filterCenters = unitCodes(decodeUnitValues(params.units), "center");
  const centers = filterCenters.length > 0 ? filterCenters : scope.all ? [] : scope.centerCodes;
  const [scholars, dismissals, nih, members, students, suggestions] = await Promise.all([
    db.scholar.findMany({
      where: { cwid: { in: list } },
      select: {
        cwid: true,
        slug: true,
        preferredName: true,
        roleCategory: true,
        primaryTitle: true,
        primaryDepartment: true,
        orcid: true,
        orcidConfirmedAt: true,
        orcidConfirmMethod: true,
        status: true,
        campus: true,
        collegeCode: true,
      },
    }),
    db.orcidDismissal.findMany({ where: { cwid: { in: list } }, select: { cwid: true, orcid: true } }),
    db.grant.groupBy({ by: ["cwid"], where: { cwid: { in: list }, nihIc: { not: null } } }),
    centers.length === 0
      ? Promise.resolve([])
      : db.centerMembership.findMany({
          where: { centerCode: { in: centers }, cwid: { in: list } },
          select: {
            centerCode: true,
            cwid: true,
            programCode: true,
            membershipType: true,
            startDate: true,
            endDate: true,
            membershipRoleKey: true,
          },
          orderBy: { centerCode: "asc" },
        }),
    db.studentPhdProgram.findMany({
      // Active rows only: expired / graduated rows linger for alumni who may now be
      // faculty or postdocs, and those must not get Program / Graduation year values.
      where: { cwid: { in: list }, status: "student:active" },
      select: { cwid: true, program: true, expectedGradYear: true },
    }),
    loadBestOpenSuggestions(db),
  ]);
  const dismissed = new Set(
    withoutDismissed(
      scholars.flatMap((s) => (s.orcid === null ? [] : [{ cwid: s.cwid, orcid: s.orcid }])),
      dismissals,
    ).map((s) => s.cwid),
  );
  const nihCwids = new Set(nih.map((g) => g.cwid));
  const today = utcToday();
  const center = new Map<string, { programCode: string | null; membershipType: string | null }>();
  for (const m of members) {
    if (center.has(m.cwid) || !isCurrentCenterMembership(m, today)) continue;
    center.set(m.cwid, { programCode: m.programCode, membershipType: m.membershipType });
  }
  const student = new Map(
    students.map((p) => [p.cwid, { program: p.program, gradYear: p.expectedGradYear }]),
  );
  return scholars
    .map((s) =>
      buildOrcidPersonRow(s, {
        // Held but not in the non-dismissed set = the person removed that very iD.
        dismissedOrcid: s.orcid !== null && !dismissed.has(s.cwid),
        suggestion: suggestions.get(s.cwid),
        nih: nihCwids.has(s.cwid),
        center: center.get(s.cwid),
        student: isEnrolledDoctoralStudent(s.roleCategory) ? student.get(s.cwid) : undefined,
      }),
    )
    .sort((a, b) => a.name.localeCompare(b.name) || a.cwid.localeCompare(b.cwid));
}
