/**
 * The per-person facts Matcha shows under a purpose that asks for them
 * (`lib/edit/matcha-person-facts.ts`): ONE batched read over the people on screen, live when the
 * page loads (`POST /api/edit/matcha/facts`) and when a brief or briefing page needs them. Never
 * frozen into a stored run, never read by the ranking.
 *
 * Every fact here is one the public profile already shows, read with the profile's rules
 * (`lib/api/profile.ts`): leadership lines from `OrgUnitRoleAssignment` (leadership roles that
 * are titles, all four unit kinds) and Vice Chair roles (`UnitLeadershipRole`, behind its flag);
 * honors that are published and shown on the profile; `hasClinicalProfile`.
 *
 * Server-only. Press comment adds disclosures, inferred conflicts and times quoted here.
 */
import { db } from "@/lib/db";
import { isUnitLeadershipEnabled } from "@/lib/edit/unit-leadership-flags";
import type { MatchaHonorFact, MatchaPersonFacts } from "@/lib/edit/matcha-person-facts";
import { LEADERSHIP_ENTITY_TYPE, viceChairTitleLine } from "@/lib/api/unit-leadership-roles";
import {
  CENTER_ENTITY_TYPE,
  CENTER_PROGRAM_ENTITY_TYPE,
  formatLeadershipTitle,
} from "@/lib/org-unit-roles";
import { isEndowed } from "@/lib/scholar-title";
import { leadershipTierRank } from "@/lib/unit-leadership";

/** The unit kinds whose leadership roles are profile titles, in the profile's line order. */
const UNIT_ORDER = ["department", "division", CENTER_ENTITY_TYPE, CENTER_PROGRAM_ENTITY_TYPE];

function groupByCwid<T extends { cwid: string }>(rows: readonly T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const list = out.get(r.cwid);
    if (list) list.push(r);
    else out.set(r.cwid, [r]);
  }
  return out;
}

/** Newest first, unknown years last; ties keep the query order (name). */
function byYearDesc(a: MatchaHonorFact, b: MatchaHonorFact): number {
  if (a.year === b.year) return 0;
  if (a.year === null) return 1;
  if (b.year === null) return -1;
  return b.year - a.year;
}

export async function loadMatchaPersonFacts(
  cwids: readonly string[],
): Promise<Map<string, MatchaPersonFacts>> {
  const out = new Map<string, MatchaPersonFacts>();
  const ids = [...new Set(cwids)];
  if (ids.length === 0) return out;
  const client = db.read;

  const [scholars, assignments, viceChairs, honors] = await Promise.all([
    client.scholar.findMany({
      where: { cwid: { in: ids } },
      select: {
        cwid: true,
        primaryTitle: true,
        workingTitle: true,
        edPrimaryTitle: true,
        hasClinicalProfile: true,
      },
    }),
    client.orgUnitRoleAssignment.findMany({
      where: {
        cwid: { in: ids },
        entityType: { in: UNIT_ORDER },
        role: { roleGroup: "leadership", profileTitle: true },
      },
      select: {
        cwid: true,
        entityType: true,
        entityId: true,
        interim: true,
        role: { select: { label: true } },
      },
      orderBy: [{ sortOrder: "asc" }, { entityId: "asc" }],
    }),
    isUnitLeadershipEnabled()
      ? client.unitLeadershipRole.findMany({
          where: { cwid: { in: ids }, entityType: LEADERSHIP_ENTITY_TYPE, showOnProfile: true },
          select: { cwid: true, entityId: true, displayTitle: true, tier: true },
        })
      : Promise.resolve([]),
    client.honor.findMany({
      where: { cwid: { in: ids }, status: "published", showOnProfile: true },
      select: { cwid: true, name: true, organization: true, year: true },
      orderBy: [{ year: "desc" }, { name: "asc" }],
    }),
  ]);

  // Unit names, one batched read per kind; the assignment carries only the unit's code.
  const codes = (kind: string) => [
    ...new Set(assignments.filter((a) => a.entityType === kind).map((a) => a.entityId)),
  ];
  const deptCodes = [...new Set([...codes("department"), ...viceChairs.map((v) => v.entityId)])];
  const programPairs = codes(CENTER_PROGRAM_ENTITY_TYPE).map((id) => {
    const [centerCode, code] = id.split(":");
    return { centerCode: centerCode ?? "", code: code ?? "" };
  });
  const [depts, divs, centers, programs] = await Promise.all([
    deptCodes.length
      ? client.department.findMany({
          where: { code: { in: deptCodes } },
          select: { code: true, name: true, officialName: true },
        })
      : Promise.resolve([]),
    codes("division").length
      ? client.division.findMany({
          where: { code: { in: codes("division") } },
          select: { code: true, name: true },
        })
      : Promise.resolve([]),
    codes(CENTER_ENTITY_TYPE).length
      ? client.center.findMany({
          where: { code: { in: codes(CENTER_ENTITY_TYPE) } },
          select: { code: true, name: true, officialName: true },
        })
      : Promise.resolve([]),
    programPairs.length
      ? client.centerProgram.findMany({
          where: { OR: programPairs },
          select: {
            centerCode: true,
            code: true,
            label: true,
            center: { select: { name: true, officialName: true } },
          },
        })
      : Promise.resolve([]),
  ]);
  const deptBy = new Map(depts.map((d) => [d.code, d]));
  const unitName = new Map<string, string>([
    ...depts.map((d) => [`department|${d.code}`, d.officialName ?? d.name] as const),
    ...divs.map((d) => [`division|${d.code}`, d.name] as const),
    ...centers.map((c) => [`${CENTER_ENTITY_TYPE}|${c.code}`, c.officialName ?? c.name] as const),
    ...programs.map(
      (p) =>
        [
          `${CENTER_PROGRAM_ENTITY_TYPE}|${p.centerCode}:${p.code}`,
          `${p.label} (${p.center.officialName ?? p.center.name})`,
        ] as const,
    ),
  ]);

  const assignmentsBy = groupByCwid(assignments);
  const viceBy = groupByCwid(viceChairs);
  const honorsBy = groupByCwid(honors);
  for (const s of scholars) {
    const mine = assignmentsBy.get(s.cwid) ?? [];
    const line = (kind: string) =>
      mine
        .filter((a) => a.entityType === kind)
        .flatMap((a) => {
          const name = unitName.get(`${kind}|${a.entityId}`);
          // A row whose unit vanished contributes no line rather than a half-rendered one.
          return name ? [`${formatLeadershipTitle(a.role.label, a.interim)}, ${name}`] : [];
        });
    const vice = [...(viceBy.get(s.cwid) ?? [])]
      .sort(
        (a, b) =>
          leadershipTierRank(a.tier) - leadershipTierRank(b.tier) ||
          a.displayTitle.localeCompare(b.displayTitle),
      )
      .flatMap((v) => {
        const d = deptBy.get(v.entityId);
        return d ? [viceChairTitleLine(v.displayTitle, d.officialName ?? d.name, d.name)] : [];
      });
    // The profile's order: department, Vice Chair, division, center, program.
    const titles = [
      ...line("department"),
      ...vice,
      ...line("division"),
      ...line(CENTER_ENTITY_TYPE),
      ...line(CENTER_PROGRAM_ENTITY_TYPE),
    ].filter((t, i, all) => t !== s.primaryTitle && all.indexOf(t) === i);
    const named =
      [s.primaryTitle, s.workingTitle, s.edPrimaryTitle].find(
        (t): t is string => typeof t === "string" && isEndowed(t),
      ) ?? null;
    out.set(s.cwid, {
      leadershipTitles: titles,
      namedProfessorship: named,
      honors: (honorsBy.get(s.cwid) ?? [])
        .map((h) => ({ name: h.name, organization: h.organization, year: h.year }))
        .sort(byYearDesc),
      seesPatients: s.hasClinicalProfile,
    });
  }
  return out;
}
