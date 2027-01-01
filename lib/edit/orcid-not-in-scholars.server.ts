/**
 * ORCID queue, "Former and alumni" tab (mode `nis`): the loader `GET
 * /api/edit/orcid-queue/not-in-scholars` reads. Server-only and read-only; the
 * client imports the pure sibling `orcid-not-in-scholars.ts`. Each row carries
 * the decision made on it (`person_orcid`, `person_orcid_dismissal`), if any;
 * the writes are in `person-orcid.server.ts`.
 *
 * One row per `person_orcid_candidate` pair, all of them (about a thousand): the
 * page filters and sorts. The record's name is the kept registry record's (`orcid_registry_record`); nothing is fetched from ORCID.
 *
 * WHO THE PERSON IS comes from the tables etl/orcid-registry/alumni.ts matched
 * them from, by kind: `phd_mentor_relationship` then `student_phd_program`
 * (name, program, conferral or end year), `postdoc_mentor_relationship` (name,
 * the mentor's department, end year), `aoc_mentee` (name, graduation year), and
 * the soft-deleted `scholar` row for a former scholar (name, department), else
 * their latest `wcm_appointment` (name, division or department, end year).
 *
 * SENT FROM PUBLICATION MANAGER (`ORCID_RPM_PROPOSAL`): every row is joined to
 * `person_orcid_proposal` for the RPM line (curator, PMID), whatever its kind;
 * alumni evidence keeps the row's kind when both name the pair. A
 * `reciter_person` row is named by RPM's snapshot (subject name, title,
 * department); nothing is read from `identity`. Flag off: those rows are not
 * listed and no row carries the RPM line.
 *
 * THE RATING is the pair's `person_orcid_evidence` row, written weekly by
 * etl/orcid-evidence; none for a pair matched since. `alsoFor` is every active
 * profile the queue itself rates Strong for the same iD (`orcid_candidate_evidence`).
 */
import type { PrismaClient } from "@/lib/generated/prisma/client";
import type { PersonEvidenceDetail } from "@/lib/edit/orcid-not-in-scholars";
import { formatPublishedName } from "@/lib/postnominal";

import type {
  OrcidNotInScholarsDecided,
  OrcidNotInScholarsList,
  OrcidNotInScholarsRow,
  OrcidPersonKind,
  OrcidPersonRating,
} from "./orcid-not-in-scholars";
import {
  isMdPhdProgramCode,
  isMdPhdProgramType,
  isOrcidRpmProposalEnabled,
  MD_PHD_PROGRAM,
  RECITER_PERSON_KIND,
} from "./orcid-not-in-scholars";

type Client = Pick<
  PrismaClient,
  | "aocMentee"
  | "department"
  | "division"
  | "orcidCandidateEvidence"
  | "orcidRegistryRecord"
  | "personOrcidCandidate"
  | "personOrcid"
  | "personOrcidDismissal"
  | "personOrcidEvidence"
  | "personOrcidProposal"
  | "phdMentorRelationship"
  | "postdocMentorRelationship"
  | "scholar"
  | "studentPhdProgram"
  | "wcmAppointment"
>;

const key = (cwid: string) => cwid.trim().toLowerCase();
const full = (first: string | null | undefined, last: string | null | undefined) =>
  last?.trim() ? `${first?.trim() ?? ""} ${last.trim()}`.trim() : null;
/** JSON columns come back parsed (MySQL) or as text (MariaDB's JSON alias). */
function asArray(v: unknown): unknown[] {
  if (typeof v !== "string") return Array.isArray(v) ? v : [];
  try {
    const x: unknown = JSON.parse(v);
    return Array.isArray(x) ? x : [];
  } catch {
    return [];
  }
}

/** The row per mentee with the highest `rank` (the most recent one). */
function latestBy<T extends { menteeCwid: string }>(
  rows: T[],
  rank: (r: T) => number,
): Map<string, T> {
  const out = new Map<string, T>();
  for (const r of rows) {
    const k = key(r.menteeCwid);
    const held = out.get(k);
    if (!held || rank(r) > rank(held)) out.set(k, r);
  }
  return out;
}

/** `orcid`: only the pairs of that iD. `light`: the band without its papers and
 *  line (the look-up shows neither). Both default to the whole list. */
export async function loadOrcidNotInScholars(
  client: Client,
  { orcid, light = false }: { orcid?: string; light?: boolean } = {},
): Promise<OrcidNotInScholarsList> {
  const rpmOn = isOrcidRpmProposalEnabled();
  const pairs = await client.personOrcidCandidate.findMany({
    where: {
      ...(orcid ? { orcid } : {}),
      ...(rpmOn ? {} : { personKind: { not: RECITER_PERSON_KIND } }),
    },
    select: { cwid: true, orcid: true, personKind: true, givenAgrees: true },
  });
  if (pairs.length === 0) return { rows: [] };
  const cwids = [...new Set(pairs.map((p) => p.cwid))];
  const mentee = { menteeCwid: { in: cwids } };
  const iDs = [...new Set(pairs.map((p) => p.orcid))];

  const [records, phd, programs, postdoc, aoc, evidence, active, confirmed, dismissed, proposals] = await Promise.all([
    client.orcidRegistryRecord.findMany({
      where: { orcid: { in: iDs } },
      select: {
        orcid: true,
        givenNames: true,
        familyNames: true,
        creditName: true,
        otherNames: true,
      },
    }),
    client.phdMentorRelationship.findMany({
      where: mentee,
      select: {
        menteeCwid: true,
        menteeFirstName: true,
        menteeLastName: true,
        majorDesc: true,
        conferralYear: true,
      },
    }),
    client.studentPhdProgram.findMany({
      where: { cwid: { in: cwids } },
      select: {
        cwid: true,
        firstName: true,
        lastName: true,
        program: true,
        programCode: true,
        endDate: true,
      },
    }),
    client.postdocMentorRelationship.findMany({
      where: mentee,
      select: {
        menteeCwid: true,
        menteeFirstName: true,
        menteeLastName: true,
        mentorDepartment: true,
        endDate: true,
      },
    }),
    client.aocMentee.findMany({
      where: mentee,
      select: {
        menteeCwid: true,
        firstName: true,
        lastName: true,
        graduationYear: true,
        programType: true,
      },
    }),
    client.personOrcidEvidence.findMany({
      where: { orcid: { in: iDs } },
      select: { cwid: true, orcid: true, band: true, shared: true, detail: !light },
    }),
    light
      ? []
      : client.orcidCandidateEvidence.findMany({
          where: {
            orcid: { in: iDs },
            band: { in: ["strong", "email_verified"] },
            scholar: { deletedAt: null },
          },
          select: {
            cwid: true,
            orcid: true,
            scholar: {
              select: { preferredName: true, fullName: true, postnominal: true, roleCategory: true },
            },
          },
        }),
    // Step 7: what was decided. The weekly sweep keeps writing these pairs.
    client.personOrcid.findMany({
      where: { cwid: { in: cwids } },
      select: { cwid: true, orcid: true, confirmedAt: true, confirmedBy: true },
    }),
    client.personOrcidDismissal.findMany({
      where: { cwid: { in: cwids } },
      select: { cwid: true, orcid: true, dismissedAt: true, dismissedBy: true },
    }),
    rpmOn
      ? client.personOrcidProposal.findMany({
          where: { cwid: { in: cwids } },
          select: {
            cwid: true,
            orcid: true,
            pmid: true,
            subjectName: true,
            subjectTitle: true,
            subjectDepartment: true,
            proposedBy: true,
            proposedAt: true,
          },
        })
      : [],
  ]);
  const proposalOf = new Map(proposals.map((p) => [`${key(p.cwid)}|${p.orcid}`, p]));
  const decidedOf = new Map<string, OrcidNotInScholarsDecided>([
    ...dismissed.map((d) => [
      `${key(d.cwid)}|${d.orcid}`,
      { kind: "dismissed" as const, at: d.dismissedAt.toISOString(), by: d.dismissedBy },
    ] as const),
    ...confirmed.map((c) => [
      `${key(c.cwid)}|${c.orcid}`,
      { kind: "confirmed" as const, at: c.confirmedAt.toISOString(), by: c.confirmedBy },
    ] as const),
  ]);

  const rated = evidence.map((e) => ({
    ...e,
    detail: ((typeof e.detail === "string" ? JSON.parse(e.detail) : e.detail) ??
      {}) as Partial<PersonEvidenceDetail>,
  }));
  // The people whose evidence fits an iD as well as someone else's does, tied
  // people no row lists included. One person there: the rival is their other iD.
  const rivalsOf = new Map<string, number>();
  for (const e of rated)
    if (e.detail.heldBack === "rival") rivalsOf.set(e.orcid, (rivalsOf.get(e.orcid) ?? 0) + 1);
  const ratingOf = new Map<string, OrcidPersonRating>(
    rated.map((e) => [
      `${key(e.cwid)}|${e.orcid}`,
      {
        band: e.band as OrcidPersonRating["band"],
        shared: e.shared,
        papers: e.detail.papers ?? [],
        line: e.detail.line ?? null,
        rival:
          e.detail.heldBack === "namesake"
            ? "namesake"
            : e.detail.heldBack !== "rival"
              ? null
              : rivalsOf.get(e.orcid)! > 1
                ? "person"
                : "id",
      },
    ]),
  );
  const [scholars, appointments, depts, divs] = await Promise.all([
    client.scholar.findMany({
      where: { cwid: { in: cwids } },
      select: {
        cwid: true,
        preferredName: true,
        fullName: true,
        postnominal: true,
        roleCategory: true,
        primaryDepartment: true,
      },
    }),
    client.wcmAppointment.findMany({
      where: { cwid: { in: cwids } },
      select: {
        cwid: true,
        givenName: true,
        surname: true,
        deptCode: true,
        divCode: true,
        endDate: true,
        isCurrent: true,
      },
    }),
    client.department.findMany({ select: { code: true, name: true } }),
    client.division.findMany({ select: { code: true, name: true } }),
  ]);

  const recordOf = new Map(records.map((r) => [r.orcid, r]));
  const scholarOf = new Map(scholars.map((s) => [key(s.cwid), s]));
  const phdOf = latestBy(phd, (r) => r.conferralYear ?? 0);
  const programOf = new Map(programs.map((r) => [key(r.cwid), r]));
  const postdocOf = latestBy(postdoc, (r) => r.endDate?.getTime() ?? Infinity);
  const aocOf = latestBy(aoc, (r) => r.graduationYear ?? 0);
  const appointmentOf = latestBy(
    appointments.map((r) => ({ ...r, menteeCwid: r.cwid })),
    // The latest to end; of two that ended together, the one that names a division.
    (r) => (r.endDate?.getTime() ?? Infinity) + (r.divCode ? 1 : 0),
  );
  const deptName = new Map(depts.map((d) => [d.code, d.name]));
  const divName = new Map(divs.map((d) => [d.code, d.name]));
  const nameOf = (
    s:
      | Pick<(typeof scholars)[number], "preferredName" | "fullName" | "postnominal" | "roleCategory">
      | undefined,
  ) => {
    const name = s?.preferredName ?? s?.fullName;
    return s && name ? formatPublishedName(name, s.postnominal, s.roleCategory) : null;
  };
  const published = (cwid: string) => nameOf(scholarOf.get(key(cwid)));

  // MD-PhD, from any AOC-sheet row or the program table's code.
  const mdPhd = new Set([
    ...aoc.filter((r) => isMdPhdProgramType(r.programType)).map((r) => key(r.menteeCwid)),
    ...programs.filter((r) => isMdPhdProgramCode(r.programCode)).map((r) => key(r.cwid)),
  ]);

  const rows: OrcidNotInScholarsRow[] = pairs.map((pair) => {
    const k = key(pair.cwid);
    const kind = pair.personKind as OrcidPersonKind;
    const proposal = proposalOf.get(`${k}|${pair.orcid}`);
    const [p, sp, pd, a, s, ap] = [
      phdOf.get(k),
      programOf.get(k),
      postdocOf.get(k),
      aocOf.get(k),
      scholarOf.get(k),
      appointmentOf.get(k),
    ];
    const names = {
      phd: full(p?.menteeFirstName, p?.menteeLastName) ?? full(sp?.firstName, sp?.lastName),
      postdoc: full(pd?.menteeFirstName, pd?.menteeLastName),
      md: full(a?.firstName, a?.lastName),
    };
    const who =
      kind === "phd_alumnus"
        ? {
            name: names.phd,
            program: p?.majorDesc ?? sp?.program ?? null,
            year: p?.conferralYear ?? sp?.endDate?.getUTCFullYear() ?? null,
          }
        : kind === "postdoc_alumnus"
          ? {
              name: names.postdoc,
              program: pd?.mentorDepartment ?? null,
              year: pd?.endDate?.getUTCFullYear() ?? null,
            }
          : kind === "md_alumnus"
            ? {
                name: names.md,
                program: mdPhd.has(k) ? MD_PHD_PROGRAM : null,
                year: a?.graduationYear ?? null,
              }
            : kind === RECITER_PERSON_KIND
              ? {
                  // RPM's snapshot from when the curator clicked Send.
                  name: proposal?.subjectName?.trim() || null,
                  program:
                    [proposal?.subjectTitle, proposal?.subjectDepartment]
                      .map((x) => x?.trim())
                      .filter(Boolean)
                      .join(" · ") || null,
                  year: null,
                }
              : {
                  name: published(pair.cwid) ?? full(ap?.givenName, ap?.surname),
                  program:
                    divName.get(ap?.divCode ?? "") ??
                    s?.primaryDepartment ??
                    deptName.get(ap?.deptCode ?? "") ??
                    null,
                  // Still here without a profile: not someone who left.
                  year: ap && !ap.isCurrent ? (ap.endDate?.getUTCFullYear() ?? null) : null,
                };
    const record = recordOf.get(pair.orcid);
    return {
      cwid: pair.cwid,
      // The kind's own table first, then any table that names them.
      name: who.name ?? names.phd ?? names.postdoc ?? names.md ?? published(pair.cwid),
      kind,
      program: who.program?.trim() || null,
      year: who.year,
      orcid: pair.orcid,
      orcidName: record
        ? record.creditName?.trim() ||
          full(record.givenNames, record.familyNames) ||
          record.givenNames?.trim() ||
          // Some records carry their name only under "also known as".
          asArray(record.otherNames).find((x): x is string => typeof x === "string" && !!x.trim()) ||
          null
        : null,
      givenAgrees: pair.givenAgrees === "full" ? "full" : "initial",
      rating: ratingOf.get(`${k}|${pair.orcid}`) ?? null,
      alsoFor: active
        .filter((a) => a.orcid === pair.orcid && key(a.cwid) !== k)
        .map((a) => ({ cwid: a.cwid, name: nameOf(a.scholar) })),
      decided: decidedOf.get(`${k}|${pair.orcid}`) ?? null,
      rpm: proposal
        ? {
            by: proposal.proposedBy,
            pmid: proposal.pmid === null ? null : String(proposal.pmid),
            at: proposal.proposedAt.toISOString(),
          }
        : null,
    };
  });
  return { rows };
}
