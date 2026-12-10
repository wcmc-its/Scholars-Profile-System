/**
 * ORCID queue, Not in Scholars view (`/edit/orcid-queue`, mode "Not in
 * Scholars"): the registry records name-matched to one former trainee or former
 * scholar who has no Scholars profile (`person_orcid_candidate`). The flags, the
 * row type and the pure filter and sort.
 *
 * 🔴 CLIENT-BUNDLED: `components/edit/orcid-queue/not-in-scholars.tsx` imports
 * this at runtime. Never import `@/lib/db` or anything that builds a Prisma
 * client here. The loader is in `orcid-not-in-scholars.server.ts`.
 */

/** `ORCID_NOT_IN_SCHOLARS_VIEW`: exactly "on" shows the mode and opens its route. */
export function isOrcidNotInScholarsViewEnabled(): boolean {
  return process.env.ORCID_NOT_IN_SCHOLARS_VIEW === "on";
}

/** `ORCID_NOT_IN_SCHOLARS_DECIDE` (step 7): exactly "on" gives librarians
 *  Confirm and Not them on the list, and opens its write route. */
export function isOrcidNotInScholarsDecideEnabled(): boolean {
  return process.env.ORCID_NOT_IN_SCHOLARS_DECIDE === "on";
}

/** `ORCID_NOT_IN_SCHOLARS_UNIT` (step 7, PR 3): exactly "on" opens the list to
 *  unit administrators, narrowed to the people their units reach
 *  (`orcid-not-in-scholars-scope.server.ts`). Confirm and Not them follow
 *  `ORCID_NOT_IN_SCHOLARS_DECIDE`. */
export function isOrcidNotInScholarsUnitEnabled(): boolean {
  return process.env.ORCID_NOT_IN_SCHOLARS_UNIT === "on";
}

/** `ORCID_RPM_PROPOSAL`: exactly "on" lists the pairs a Publication Manager
 *  curator sent to Scholars (kind `reciter_person`, and the RPM line on any row
 *  RPM also sent). Superusers only: a unit administrator never sees them. */
export function isOrcidRpmProposalEnabled(): boolean {
  return process.env.ORCID_RPM_PROPOSAL === "on";
}

/** Sent from Publication Manager: someone with no scholar row and no alumni
 *  match, named by RPM's snapshot (`person_orcid_proposal`). */
export const RECITER_PERSON_KIND = "reciter_person";

/** A decision already made on a pair: the iD confirmed for the person
 *  (`person_orcid`), or ruled out for them (`person_orcid_dismissal`). */
export type OrcidNotInScholarsDecided = {
  kind: "confirmed" | "dismissed";
  /** ISO time. */
  at: string;
  /** Who decided: a cwid. */
  by: string;
};

/** `person_orcid_candidate.person_kind`, in the order the Who filter lists them. */
export const ORCID_PERSON_KINDS = [
  "phd_alumnus",
  "postdoc_alumnus",
  "md_alumnus",
  "former_scholar",
  "reciter_person",
] as const;
export type OrcidPersonKind = (typeof ORCID_PERSON_KINDS)[number];

/** The Who filter's pills. */
export const ORCID_PERSON_KIND_GROUP_LABEL: Record<OrcidPersonKind, string> = {
  phd_alumnus: "PhD alumni",
  postdoc_alumnus: "Postdoc alumni",
  md_alumnus: "MD alumni",
  former_scholar: "Former scholars",
  reciter_person: "From Publication Manager",
};

/** One person's kind, on their row. */
export const ORCID_PERSON_KIND_LABEL: Record<OrcidPersonKind, string> = {
  phd_alumnus: "PhD alum",
  postdoc_alumnus: "Postdoc alum",
  md_alumnus: "MD alum",
  former_scholar: "Former scholar",
  reciter_person: "From Publication Manager",
};

export type OrcidGivenAgrees = "full" | "initial";

export type OrcidMentorPaper = {
  /** The SPS publication key: digits for PubMed, `SCOPUS:…` otherwise. */
  pmid: string;
  title: string;
  journal: string | null;
  year: number | null;
};

export type OrcidNotInScholarsRow = {
  cwid: string;
  /** The person's name as our tables hold it; null when none does. */
  name: string | null;
  kind: OrcidPersonKind;
  /** PhD program, a postdoc's department, a former scholar's department. */
  program: string | null;
  /** Conferral, graduation or end year. */
  year: number | null;
  orcid: string;
  /** The name on the ORCID record, as the registry sweep kept it. */
  orcidName: string | null;
  givenAgrees: OrcidGivenAgrees;
  institutions: string[];
  /** Papers on file with the one mentor they share the most with. */
  copubs: number;
  mentor: { cwid: string; name: string | null } | null;
  /** Those papers, newest first: all of them when the full list is on file,
   *  else the most recent few, else none. */
  papers: OrcidMentorPaper[];
  /** null: still open. */
  decided: OrcidNotInScholarsDecided | null;
  /** A Publication Manager curator sent this pair (`person_orcid_proposal`),
   *  whatever the row's kind; null when none did or `ORCID_RPM_PROPOSAL` is off. */
  rpm?: OrcidRpmProposal | null;
};

export type OrcidRpmProposal = {
  /** The curator's uid in Publication Manager. */
  by: string;
  /** The paper the iD was printed on; null when RPM sent none. */
  pmid: string | null;
  /** ISO time. */
  at: string;
};

/** "Sent from RPM by <curator>, PMID <n>". Pure. */
export const rpmProposalLine = (p: OrcidRpmProposal) =>
  `Sent from RPM by ${p.by}${p.pmid ? `, PMID ${p.pmid}` : ""}`;

/** An MD alum's `program` when the MD-PhD program office lists them. */
export const MD_PHD_PROGRAM = "MD-PhD";

/** An MD-PhD marker, however a source spells it: `aoc_mentee.program_type` is
 *  "MDPHD", Jenzabar's is "MD-PhD"; `student_phd_program` codes are "MDPHD" or
 *  "MP*" (MD-PhD WGS programs). */
export const isMdPhdProgramType = (v: string | null | undefined) =>
  (v ?? "").toLowerCase().replace(/[^a-z]/g, "") === "mdphd";
export const isMdPhdProgramCode = (v: string | null | undefined) => /^(MDPHD|MP)/i.test(v ?? "");

/** "PhD alum · Neuroscience · 2019"; an MD alum's year reads "Class of 2018",
 *  and an MD-PhD alum reads "MD-PhD alum". */
export const notInScholarsWhoLine = (r: Pick<OrcidNotInScholarsRow, "kind" | "program" | "year">) =>
  [
    r.kind === "md_alumnus" && r.program === MD_PHD_PROGRAM
      ? "MD-PhD alum"
      : (ORCID_PERSON_KIND_LABEL[r.kind] ?? r.kind),
    r.kind === "md_alumnus" && r.program === MD_PHD_PROGRAM ? null : r.program,
    r.year === null ? null : r.kind === "md_alumnus" ? `Class of ${r.year}` : String(r.year),
  ]
    .filter(Boolean)
    .join(" · ");

export type OrcidNotInScholarsList = { rows: OrcidNotInScholarsRow[] };

/** A unit administrator's list (PR 3): only the people their units reach, only
 *  open pairs (a decided row carries the decider's CWID), and a mentor by name
 *  only: an unnamed mentor's CWID may be outside their units. */
export function narrowNotInScholarsForUnit(
  list: OrcidNotInScholarsList,
  inScope: ReadonlySet<string>,
): OrcidNotInScholarsList {
  return {
    rows: list.rows
      .filter(
        (r) =>
          !r.decided &&
          // Sent from Publication Manager: superusers only for the pilot.
          r.kind !== RECITER_PERSON_KIND &&
          inScope.has(r.cwid.trim().toLowerCase()),
      )
      .map((r) => ({
        ...r,
        mentor: r.mentor?.name ? { cwid: "", name: r.mentor.name } : null,
        rpm: null,
      })),
  };
}

export type OrcidNotInScholarsFilter = {
  kind: OrcidPersonKind | null;
  given: OrcidGivenAgrees | null;
};

export function matchesNotInScholarsFilter(
  r: Pick<OrcidNotInScholarsRow, "kind" | "givenAgrees">,
  f: OrcidNotInScholarsFilter,
): boolean {
  return (!f.kind || r.kind === f.kind) && (!f.given || r.givenAgrees === f.given);
}

/** Most papers with a mentor first, then a full given name, then by name. */
export function compareNotInScholars(a: OrcidNotInScholarsRow, b: OrcidNotInScholarsRow): number {
  return (
    b.copubs - a.copubs ||
    Number(b.givenAgrees === "full") - Number(a.givenAgrees === "full") ||
    (a.name ?? "￿").localeCompare(b.name ?? "￿") ||
    a.cwid.localeCompare(b.cwid) ||
    a.orcid.localeCompare(b.orcid)
  );
}
