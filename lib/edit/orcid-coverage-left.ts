/**
 * ORCID coverage, the Status filter's four former groups (Paul, 2026-12-22): people
 * who left or graduated from Weill Cornell Medicine. Each group has its own rate; none
 * is ever in the current percentages. WCM only: Cornell Ithaca keeps no such record.
 *
 * Who: a CWID with no active profile and no current appointment, counted ONCE, by the
 * most recent of
 *  - their ended appointments (`wcm_appointment`): person type, department, division;
 *  - a PhD (`phd_mentor_relationship.conferral_year`, else an ended program row whose
 *    exit reason is a graduation: withdrawals and transfers are not alumni);
 *  - an MD (`aoc_mentee.graduation_year`: only students with a research mentor on file).
 * A degree year still to come, or none on file, is not counted.
 *
 * Have an iD: one confirmed for them (`person_orcid`) or on their old profile.
 * Suggestion to review: an iD matched to them (`person_orcid_candidate`) that
 * nobody has confirmed or ruled out, as the queue's "Former and alumni" tab lists.
 */
import type { PrismaClient } from "@/lib/generated/prisma/client";
import { foldRankType } from "@/lib/api/data-quality";
import type { DataQualityScope } from "@/lib/edit/data-quality";
import type { FormerGroup } from "@/lib/edit/orcid-coverage-status";
import { PERSON_TYPE_ANY, parseUnitValue } from "@/lib/edit/person-filter";
import { byCareerStage, formatRoleCategory } from "@/lib/role-display";
import { RECENT_SINCE } from "@/lib/wcm-appointments";

/** Person type → group. A type not listed is in no group and is not counted. */
const GROUP_OF: Record<string, FormerGroup> = {
  full_time_faculty: "faculty",
  part_time_faculty: "faculty",
  affiliated_faculty: "faculty",
  emeritus: "faculty",
  postdoc: "postdocs",
  fellow: "postdocs",
  non_faculty_academic: "staff",
  doctoral_student: "alumni",
  doctoral_student_md: "alumni",
};
/** Left out until asked for, as current ones are (`defaultCoverageTypes`). */
const isAffiliated = (type: string) => type === "affiliated_faculty" || type === "emeritus";
/** The person types a PhD graduate had, as the one type they are counted under. */
const foldPhd = (t: string) => (/^doctoral_student_(phd|mdphd)$/.test(t) ? "doctoral_student" : t);

export type LeftPerson = {
  cwid: string;
  /** The person type they are counted under, rank types folded as the page does. */
  type: string;
  /** The year they left or graduated. */
  year: number;
  deptCode: string | null;
  divCode: string | null;
  deptName: string | null;
  divName: string | null;
  orcid: boolean;
  /** No iD, and an iD suggested that nobody decided. */
  review: boolean;
};

export type LeftCounts = { people: number; orcid: number; review: number };
export type LeftCoverage = {
  groups: Record<FormerGroup, LeftCounts>;
  /** Former affiliated and emeritus faculty, not in `groups`. */
  affiliatedOut: number;
  /** Employees of the picked groups who left before 2020. */
  early: number;
  /** Former employees of the picked groups, by unit value (`dept:`/`div:`) and by
   *  name (`department=`/`division=`), for tables keyed by one or the other. */
  byKey: Map<string, LeftCounts>;
};

const none = (): LeftCounts => ({ people: 0, orcid: 0, review: 0 });

/**
 * The people who left since `since`, under the page's person types, units and the
 * viewer's scope. `types`: null = nobody chose any, so every type counts, affiliated
 * and emeritus faculty only with `affiliated`; empty = every type was asked for.
 * `byKey` holds only `picked` groups. Pure.
 */
export function foldLeft(
  people: readonly LeftPerson[],
  {
    since,
    types,
    affiliated,
    units,
    scope,
    picked,
  }: {
    since: number;
    types: readonly string[] | null;
    affiliated: boolean;
    units: readonly string[];
    scope: DataQualityScope;
    picked: readonly string[];
  },
): LeftCoverage {
  const wanted = units.flatMap((v) => parseUnitValue(v) ?? []);
  const inUnit = (p: LeftPerson, kind: string, code: string) =>
    (kind === "department" && p.deptCode === code) || (kind === "division" && p.divCode === code);
  const typeOk = new Set((types ?? []).map(foldPhd));
  const anyType = types === null || types.length === 0 || typeOk.has(PERSON_TYPE_ANY);
  const add = (c: LeftCounts, p: LeftPerson) => {
    c.people += 1;
    if (p.orcid) c.orcid += 1;
    else if (p.review) c.review += 1;
  };
  const out: LeftCoverage = {
    groups: { alumni: none(), faculty: none(), postdocs: none(), staff: none() },
    affiliatedOut: 0,
    early: 0,
    byKey: new Map(),
  };
  for (const p of people) {
    const group = GROUP_OF[p.type];
    if (group === undefined || p.year < since) continue;
    if (!anyType && !typeOk.has(p.type)) continue;
    if (wanted.length > 0 && !wanted.some((u) => inUnit(p, u.kind, u.code))) continue;
    if (!scope.all && ![p.deptCode, p.divCode].some((c) => c !== null && scope.unitCodes.includes(c)))
      continue;
    if (types === null && !affiliated && isAffiliated(p.type)) {
      out.affiliatedOut += 1;
      continue;
    }
    add(out.groups[group], p);
    if (!picked.includes(group)) continue;
    if (group !== "alumni" && p.year < RECENT_SINCE.getUTCFullYear()) out.early += 1;
    const keys = [
      p.deptCode && `dept:${p.deptCode}`,
      p.divCode && `div:${p.divCode}`,
      p.deptName && `department=${p.deptName}`,
      p.divName && `division=${p.divName}`,
    ];
    for (const k of new Set(keys))
      if (k) {
        const c = out.byKey.get(k) ?? none();
        add(c, p);
        out.byKey.set(k, c);
      }
  }
  return out;
}

type Client = Pick<
  PrismaClient,
  | "wcmAppointment"
  | "phdMentorRelationship"
  | "studentPhdProgram"
  | "aocMentee"
  | "scholar"
  | "personOrcid"
  | "personOrcidCandidate"
  | "personOrcidDismissal"
  | "department"
  | "division"
>;

/** Everyone who left or graduated, unfiltered (`foldLeft` narrows). Appointments that
 *  ended before `since` are not read: they cannot be anyone's most recent in range. */
export async function loadLeftPeople(
  db: Client,
  since: number,
  thisYear = new Date().getUTCFullYear(),
): Promise<LeftPerson[]> {
  const [appointments, active, depts, divs, phds, programs, mds] = await Promise.all([
    db.wcmAppointment.findMany({
      where: {
        OR: [{ isCurrent: true }, { endDate: { gte: new Date(Date.UTC(Math.max(since, 1900), 0, 1)) } }],
      },
      select: {
        cwid: true,
        personType: true,
        deptCode: true,
        divCode: true,
        endDate: true,
        isCurrent: true,
      },
    }),
    db.scholar.findMany({ where: { deletedAt: null, status: "active" }, select: { cwid: true } }),
    db.department.findMany({ select: { code: true, name: true } }),
    db.division.findMany({ select: { code: true, name: true } }),
    db.phdMentorRelationship.findMany({
      where: { conferralYear: { not: null } },
      select: { menteeCwid: true, conferralYear: true },
    }),
    db.studentPhdProgram.findMany({
      where: { status: "student:expired" },
      select: { cwid: true, endDate: true, exitReason: true },
    }),
    db.aocMentee.findMany({
      where: { graduationYear: { not: null } },
      select: { menteeCwid: true, graduationYear: true, programType: true },
    }),
  ]);
  const key = (c: string) => c.trim().toLowerCase();
  const stillHere = new Set(active.map((s) => key(s.cwid)));
  const byCwid = new Map<string, (typeof appointments)[number][]>();
  for (const a of appointments) {
    const k = key(a.cwid);
    if (a.isCurrent) stillHere.add(k);
    const rows = byCwid.get(k);
    if (rows) rows.push(a);
    else byCwid.set(k, [a]);
  }
  type Last = { type: string; at: Date; deptCode: string | null; divCode: string | null };
  const latest = new Map<string, Last>();
  for (const [cwid, rows] of byCwid) {
    if (stillHere.has(cwid)) continue;
    // The latest to end. Of two that ended the same day, the more senior person type
    // (full-time over affiliated faculty), then the one that names a division.
    const label = (r: (typeof rows)[number]) => ({
      label: formatRoleCategory(foldRankType(r.personType)) ?? r.personType,
    });
    const last = rows.reduce((a, b) => {
      // > 0: b wins.
      const by =
        (b.endDate?.getTime() ?? 0) - (a.endDate?.getTime() ?? 0) ||
        byCareerStage(label(a), label(b)) ||
        Number(!!b.divCode) - Number(!!a.divCode);
      return by > 0 ? b : a;
    });
    if (last.endDate !== null)
      latest.set(cwid, {
        type: foldRankType(last.personType) ?? last.personType,
        at: last.endDate,
        deptCode: last.deptCode,
        divCode: last.divCode,
      });
  }
  // A degree counts when it is the more recent; an appointment that ended the same day wins.
  const degree = (cwid: string, type: string, at: Date) => {
    const k = key(cwid);
    if (stillHere.has(k) || at.getUTCFullYear() > thisYear) return;
    const was = latest.get(k);
    if (!was || at > was.at) latest.set(k, { type, at, deptCode: null, divCode: null });
  };
  // Only the year is on file: degrees are conferred in May.
  const may = (year: number) => new Date(Date.UTC(year, 4, 1));
  const conferrals = phds.filter((d) => d.conferralYear! <= thisYear);
  for (const d of conferrals) degree(d.menteeCwid, "doctoral_student", may(d.conferralYear!));
  // A conferral year is the degree itself, so it wins over the program row.
  const conferred = new Set(conferrals.map((d) => key(d.menteeCwid)));
  for (const r of programs)
    if (r.endDate && /\bgrad/i.test(r.exitReason ?? "") && !conferred.has(key(r.cwid)))
      degree(r.cwid, "doctoral_student", r.endDate);
  // "ECR" mentees are early-career researchers, not students.
  for (const m of mds.filter((r) => r.programType !== "ECR"))
    degree(m.menteeCwid, "doctoral_student_md", may(m.graduationYear!));
  const cwids = [...latest.keys()];
  if (cwids.length === 0) return [];
  const [confirmed, profiles, candidates, dismissed] = await Promise.all([
    // Whole tables: each is smaller than the list of people.
    db.personOrcid.findMany({ select: { cwid: true, orcid: true } }),
    db.scholar.findMany({
      // An equal id on a Cornell Ithaca row can be someone else (etl/ithaca-roster/plan.ts).
      where: { orcid: { not: null }, campus: { not: "ithaca" } },
      select: { cwid: true },
    }),
    db.personOrcidCandidate.findMany({ select: { cwid: true, orcid: true } }),
    db.personOrcidDismissal.findMany({ select: { cwid: true, orcid: true } }),
  ]);
  const hasId = new Set([...confirmed, ...profiles].map((r) => key(r.cwid)));
  const decided = new Set([...confirmed, ...dismissed].map((r) => `${key(r.cwid)}|${r.orcid}`));
  const open = new Set(
    candidates.filter((c) => !decided.has(`${key(c.cwid)}|${c.orcid}`)).map((c) => key(c.cwid)),
  );
  const deptName = new Map(depts.map((d) => [d.code, d.name]));
  const divName = new Map(divs.map((d) => [d.code, d.name]));
  return cwids.map((cwid) => {
    const a = latest.get(cwid)!;
    return {
      cwid,
      type: a.type,
      year: a.at.getUTCFullYear(),
      deptCode: a.deptCode,
      divCode: a.divCode,
      deptName: a.deptCode ? (deptName.get(a.deptCode) ?? null) : null,
      divName: a.divCode ? (divName.get(a.divCode) ?? null) : null,
      orcid: hasId.has(cwid),
      review: !hasId.has(cwid) && open.has(cwid),
    };
  });
}

/**
 * Whether the weekly ORCID search has covered employees who left before 2020
 * (etl/orcid-registry/alumni.ts). A `former_scholar` match for someone with no profile
 * row, hidden ones included, and only appointments that ended before 2020 can only have
 * come from that search. Until then the page says their iDs were not looked for.
 */
export async function searchedEarlyLeavers(
  db: Pick<PrismaClient, "personOrcidCandidate" | "scholar" | "wcmAppointment">,
): Promise<boolean> {
  const key = (r: { cwid: string }) => r.cwid.trim().toLowerCase();
  const matched = await db.personOrcidCandidate.findMany({
    where: { personKind: "former_scholar", source: "registry_name" },
    select: { cwid: true },
  });
  const where = { cwid: { in: matched.map((m) => m.cwid) } };
  const [profiles, appointments] = await Promise.all([
    db.scholar.findMany({ where, select: { cwid: true } }),
    db.wcmAppointment.findMany({ where, select: { cwid: true, isCurrent: true, endDate: true } }),
  ]);
  const known = new Set([
    ...profiles.map(key),
    ...appointments
      .filter((a) => a.isCurrent || (a.endDate !== null && a.endDate >= RECENT_SINCE))
      .map(key),
  ]);
  return appointments.some((a) => !known.has(key(a)));
}
