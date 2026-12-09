/**
 * ORCID iDs step 7, PR 3 (`ORCID_NOT_IN_SCHOLARS_UNIT`): which Not in Scholars
 * people a unit administrator reaches. These people have no live scholar row,
 * so their unit is derived. A person is in scope when any of these holds:
 *
 *  - Program: their `student_phd_program` program names a student program unit
 *    the admin holds (by name, inside `STUDENT_PROGRAM_DEPT_NAMES`). An `MP*`
 *    program code, or a `phd_mentor_relationship` / `aoc_mentee` row of program
 *    type MD-PhD, reaches the MD-PhD Program.
 *  - Mentor: a mentor (PhD, postdoc or AOC) is a scholar the admin reaches
 *    (`scholarsEditableViaUnitAdmin`, the one definition of that reach).
 *  - Former scholar: the department or division on their soft-deleted row.
 *
 * Staging 12-09: the union reaches 623 of 696 people; the rest stay with
 * librarians. A department grant covers its divisions.
 */
import type { PrismaClient } from "@/lib/generated/prisma/client";
import {
  type EditableUnit,
  scholarsEditableViaUnitAdmin,
  type UnitScholarBatchLookup,
} from "@/lib/edit/unit-scholar-authz";
import { isMdPhdProgramCode, isMdPhdProgramType } from "@/lib/edit/orcid-not-in-scholars";
import { STUDENT_PROGRAM_DEPT_NAMES } from "@/lib/non-academic-units";

type Client = Pick<
  PrismaClient,
  | "unitAdmin"
  | "department"
  | "division"
  | "studentPhdProgram"
  | "aocMentee"
  | "phdMentorRelationship"
  | "postdocMentorRelationship"
  | "scholar"
>;

const MD_PHD = "md-phd program";
const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

/** How a person is reached: the granted unit, or a mentor the admin reaches
 *  (the write route resolves that mentor's unit for the audit row). */
export type NotInScholarsReach = { via: EditableUnit } | { mentor: string };

/** The people among `cwids` (keys lowercased) that `actor`'s unit grants reach. */
export async function notInScholarsScopedCwids(
  client: Client,
  actor: string,
  cwids: readonly string[],
): Promise<Map<string, NotInScholarsReach>> {
  const out = new Map<string, NotInScholarsReach>();
  const people = [...new Set(cwids.map(norm))].filter(Boolean);
  if (!actor || people.length === 0) return out;
  const grants = await client.unitAdmin.findMany({
    where: { cwid: actor },
    select: { entityType: true, entityId: true },
  });
  if (grants.length === 0) return out;
  const granted = new Set(grants.map((g) => `${g.entityType}:${g.entityId}`));

  const mentee = { menteeCwid: { in: people } };
  const [depts, divs, programs, aoc, phd, postdoc, former] = await Promise.all([
    client.department.findMany({ select: { code: true, name: true } }),
    client.division.findMany({ select: { code: true, name: true, deptCode: true } }),
    client.studentPhdProgram.findMany({
      where: { cwid: { in: people } },
      select: { cwid: true, program: true, programCode: true },
    }),
    client.aocMentee.findMany({
      where: mentee,
      select: { menteeCwid: true, mentorCwid: true, programType: true },
    }),
    client.phdMentorRelationship.findMany({
      where: mentee,
      select: { menteeCwid: true, mentorCwid: true, programType: true },
    }),
    client.postdocMentorRelationship.findMany({
      where: mentee,
      select: { menteeCwid: true, mentorCwid: true },
    }),
    client.scholar.findMany({
      where: { cwid: { in: people }, deletedAt: { not: null } },
      select: { cwid: true, deptCode: true, divCode: true },
    }),
  ]);

  const parentOf = new Map(divs.map((d) => [d.code, d.deptCode]));
  /** A unit and, for a division, its department: a grant on either reaches it. */
  const keysOfDivision = (code: string) => [`division:${code}`, `department:${parentOf.get(code)}`];
  /** The first granted unit among `keys`, if any. */
  const reaches = (keys: string[]): { via: EditableUnit } | null => {
    const k = keys.find((x) => granted.has(x));
    if (!k) return null;
    const [kind, code] = k.split(":") as [EditableUnit["kind"], string];
    return { via: { kind, code } };
  };
  const add = (cwid: string, r: NotInScholarsReach | null) => {
    if (r && !out.has(norm(cwid))) out.set(norm(cwid), r);
  };

  // Program name -> unit keys, inside the student program departments only.
  const studentDepts = new Set(
    depts.filter((d) => STUDENT_PROGRAM_DEPT_NAMES.has(d.name)).map((d) => d.code),
  );
  const programKeys = new Map<string, string[]>();
  const addKeys = (name: string, keys: string[]) =>
    programKeys.set(name, [...(programKeys.get(name) ?? []), ...keys]);
  for (const d of depts)
    if (studentDepts.has(d.code)) addKeys(norm(d.name), [`department:${d.code}`]);
  for (const d of divs)
    if (studentDepts.has(d.deptCode)) addKeys(norm(d.name), keysOfDivision(d.code));

  for (const p of programs) {
    const name = isMdPhdProgramCode(p.programCode) ? MD_PHD : norm(p.program);
    add(p.cwid, reaches(programKeys.get(name) ?? []));
  }
  for (const a of [...aoc, ...phd])
    if (isMdPhdProgramType(a.programType)) add(a.menteeCwid, reaches(programKeys.get(MD_PHD) ?? []));

  for (const f of former) {
    const keys = [`department:${f.deptCode}`, ...(f.divCode ? keysOfDivision(f.divCode) : [])];
    add(f.cwid, reaches(keys));
  }

  const pairs = [...aoc, ...phd, ...postdoc].filter((m) => m.mentorCwid);
  const mentors = await scholarsEditableViaUnitAdmin(
    actor,
    [...new Set(pairs.map((m) => m.mentorCwid))],
    client as unknown as UnitScholarBatchLookup,
  );
  const mentorIn = new Set([...mentors].map(norm));
  for (const m of pairs)
    if (mentorIn.has(norm(m.mentorCwid))) add(m.menteeCwid, { mentor: m.mentorCwid });
  return out;
}
