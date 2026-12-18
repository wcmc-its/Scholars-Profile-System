/**
 * ORCID coverage, Status "Left since 2020" (Paul, 12-18, decision 4): people who
 * left Weill Cornell Medicine, counted BESIDE the page's numbers and never in a
 * percentage. Opt-in (`left=1`), WCM only: Cornell Ithaca keeps no record of who
 * left.
 *
 * Who left: report 29's rule (lib/etl/former-faculty.ts) over every person type.
 * A CWID whose WCM appointments (`wcm_appointment`) are all ended, the latest in
 * 2020 or later, and who has no active profile. They are counted by that latest
 * appointment: its person type, department and division.
 *
 * Have an iD: one confirmed for them (`person_orcid`) or on their old profile.
 * Suggestion to review: an iD matched to them (`person_orcid_candidate`) that
 * nobody has confirmed or ruled out, as the queue's "Former and alumni" tab lists.
 */
import type { PrismaClient } from "@/lib/generated/prisma/client";
import { foldRankType } from "@/lib/api/data-quality";
import type { DataQualityScope } from "@/lib/edit/data-quality";
import { parseUnitValue } from "@/lib/edit/person-filter";
import { byCareerStage, formatRoleCategory } from "@/lib/role-display";

/** Appointments ending before this are not counted. */
export const LEFT_SINCE = new Date("2020-01-01T00:00:00Z");

export type LeftPerson = {
  cwid: string;
  /** The latest appointment's person type, rank types folded as the page does. */
  type: string | null;
  deptCode: string | null;
  divCode: string | null;
  deptName: string | null;
  divName: string | null;
  orcid: boolean;
  /** No iD, and an iD suggested that nobody decided. */
  review: boolean;
};

export type LeftCounts = { people: number; orcid: number; review: number };
export type LeftCoverage = LeftCounts & {
  /** By the page's table keys: person type, `dept:`/`div:` unit value, and the
   *  department or division name (the site-wide and division tables' keys). */
  byKey: Map<string, LeftCounts>;
};

/**
 * The people who left, under the page's person types, units and the viewer's
 * scope. `types` are the settled ones (empty = every type). A picked center or
 * institution matches nobody: those keep no record of who left. Pure.
 */
export function foldLeft(
  people: LeftPerson[],
  { types, units, scope }: { types: string[]; units: string[]; scope: DataQualityScope },
): LeftCoverage {
  const picked = units.flatMap((v) => parseUnitValue(v) ?? []);
  const inUnit = (p: LeftPerson, kind: string, code: string) =>
    (kind === "department" && p.deptCode === code) || (kind === "division" && p.divCode === code);
  const kept = people.filter(
    (p) =>
      (types.length === 0 ||
        types.includes("any") ||
        (p.type !== null && types.includes(p.type))) &&
      (picked.length === 0 || picked.some((u) => inUnit(p, u.kind, u.code))) &&
      (scope.all || [p.deptCode, p.divCode].some((c) => c !== null && scope.unitCodes.includes(c))),
  );
  const add = (c: LeftCounts, p: LeftPerson) => {
    c.people += 1;
    if (p.orcid) c.orcid += 1;
    else if (p.review) c.review += 1;
  };
  const total: LeftCounts = { people: 0, orcid: 0, review: 0 };
  const byKey = new Map<string, LeftCounts>();
  for (const p of kept) {
    add(total, p);
    const keys = [
      p.type,
      p.deptCode && `dept:${p.deptCode}`,
      p.divCode && `div:${p.divCode}`,
      p.deptName,
      p.divName,
    ];
    for (const k of new Set(keys))
      if (k) {
        const c = byKey.get(k) ?? { people: 0, orcid: 0, review: 0 };
        add(c, p);
        byKey.set(k, c);
      }
  }
  return { ...total, byKey };
}

type Client = Pick<
  PrismaClient,
  | "wcmAppointment"
  | "scholar"
  | "personOrcid"
  | "personOrcidCandidate"
  | "personOrcidDismissal"
  | "department"
  | "division"
>;

/** Everyone who left since 2020, unfiltered (`foldLeft` narrows). */
export async function loadLeftPeople(db: Client): Promise<LeftPerson[]> {
  const [appointments, active, depts, divs] = await Promise.all([
    db.wcmAppointment.findMany({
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
  ]);
  const key = (c: string) => c.trim().toLowerCase();
  const stillHere = new Set(active.map((s) => key(s.cwid)));
  const byCwid = new Map<string, (typeof appointments)[number][]>();
  for (const a of appointments) byCwid.set(key(a.cwid), [...(byCwid.get(key(a.cwid)) ?? []), a]);
  const latest = new Map<string, (typeof appointments)[number]>();
  for (const [cwid, rows] of byCwid) {
    if (stillHere.has(cwid) || rows.some((r) => r.isCurrent)) continue;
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
    if (last.endDate !== null && last.endDate >= LEFT_SINCE) latest.set(cwid, last);
  }
  const cwids = [...latest.keys()];
  if (cwids.length === 0) return [];
  const [confirmed, profiles, candidates, dismissed] = await Promise.all([
    db.personOrcid.findMany({
      where: { cwid: { in: cwids } },
      select: { cwid: true, orcid: true },
    }),
    db.scholar.findMany({
      where: { cwid: { in: cwids }, orcid: { not: null } },
      select: { cwid: true },
    }),
    db.personOrcidCandidate.findMany({
      where: { cwid: { in: cwids } },
      select: { cwid: true, orcid: true },
    }),
    db.personOrcidDismissal.findMany({
      where: { cwid: { in: cwids } },
      select: { cwid: true, orcid: true },
    }),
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
      type: foldRankType(a.personType),
      deptCode: a.deptCode,
      divCode: a.divCode,
      deptName: a.deptCode ? (deptName.get(a.deptCode) ?? null) : null,
      divName: a.divCode ? (divName.get(a.divCode) ?? null) : null,
      orcid: hasId.has(cwid),
      review: !hasId.has(cwid) && open.has(cwid),
    };
  });
}
