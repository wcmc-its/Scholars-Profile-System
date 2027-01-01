/**
 * ORCID queue, the "Former and alumni" tab (`/edit/orcid-queue`, mode `nis`,
 * first called "Not in Scholars", as the files and flags still are): the registry
 * records name-matched to one former trainee or someone who left, with no
 * Scholars profile (`person_orcid_candidate`), each with its weekly rating
 * (`person_orcid_evidence`). The flags, the row type and the pure filter and sort.
 *
 * 🔴 CLIENT-BUNDLED: `components/edit/orcid-queue/not-in-scholars.tsx` imports
 * this at runtime. Never import `@/lib/db` or anything that builds a Prisma
 * client here. The loader is in `orcid-not-in-scholars.server.ts`.
 */


export type PersonBand = "strong" | "moderate" | "weak";

export type PersonPaper = { pmid: string; title: string | null; year: number | null; journal: string | null };

export type WcmLine = {
  org: string | null;
  department: string | null;
  title: string | null;
  start: number | null;
  end: number | null;
  unitMatches: boolean;
  datesMatch: boolean;
  /** The line names Weill Cornell (or carries its ROR id), not only "Cornell". */
  weill?: boolean;
};

export type PersonEvidenceDetail = {
  papers: PersonPaper[];
  /** The record's WCM line that agrees best with ours; null when it lists none. */
  line: WcmLine | null;
  /** Why a pair with strong facts is not strong. */
  heldBack: "initial_only" | "rival" | "namesake" | null;
};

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
  former_scholar: "Faculty and staff who left",
  reciter_person: "From Publication Manager",
};

/** One person's kind, on their row. */
export const ORCID_PERSON_KIND_LABEL: Record<OrcidPersonKind, string> = {
  phd_alumnus: "PhD alum",
  postdoc_alumnus: "Postdoc alum",
  md_alumnus: "MD alum",
  former_scholar: "No longer in Scholars",
  reciter_person: "From Publication Manager",
};

export type OrcidGivenAgrees = "full" | "initial";

/** The rating filter's order, best first. */
export const ORCID_PERSON_BANDS = ["strong", "moderate", "weak"] as const satisfies readonly PersonBand[];
export const ORCID_PERSON_BAND_LABEL: Record<PersonBand, string> = {
  strong: "Strong",
  moderate: "Moderate",
  weak: "Weak",
};

/** The weekly rating of one pair (`etl/orcid-evidence/former.ts`). */
export type OrcidPersonRating = {
  band: PersonBand;
  /** Accepted papers of the person that the record also lists. */
  shared: number;
  /** Those papers, at most 100. */
  papers: PersonEvidenceDetail["papers"];
  /** The record's WCM line that agrees best with ours; null when it lists none. */
  line: PersonEvidenceDetail["line"];
  /** What else the same evidence fits, when that kept the pair from Strong:
   *  `person` another person for this iD, `id` another iD for this person,
   *  `namesake` someone else at WCM with this name who is not on the list. */
  rival: "person" | "id" | "namesake" | null;
};

export type OrcidNotInScholarsRow = {
  cwid: string;
  /** The person's name as our tables hold it; null when none does. */
  name: string | null;
  kind: OrcidPersonKind;
  /** PhD program, a postdoc's department, the division or department someone left. */
  program: string | null;
  /** Conferral, graduation or end year. */
  year: number | null;
  orcid: string;
  /** The name on the ORCID record, as the registry sweep kept it. */
  orcidName: string | null;
  givenAgrees: OrcidGivenAgrees;
  /** null: matched since the last weekly rating. */
  rating: OrcidPersonRating | null;
  /** People with an active profile whom the queue rates Strong for the same iD. */
  alsoFor: { cwid: string; name: string | null }[];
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

/** "PhD alum · Neuroscience · 2019"; an MD alum's year reads "Class of 2018", an
 *  MD-PhD alum reads "MD-PhD alum", and someone who left "Left 2024 · Nephrology". */
export const notInScholarsWhoLine = (r: Pick<OrcidNotInScholarsRow, "kind" | "program" | "year">) => {
  const mdPhd = r.kind === "md_alumnus" && r.program === MD_PHD_PROGRAM;
  const left = r.kind === "former_scholar" && r.year !== null;
  return [
    left ? `Left ${r.year}` : mdPhd ? "MD-PhD alum" : (ORCID_PERSON_KIND_LABEL[r.kind] ?? r.kind),
    mdPhd ? null : r.program,
    left || r.year === null ? null : r.kind === "md_alumnus" ? `Class of ${r.year}` : String(r.year),
  ]
    .filter(Boolean)
    .join(" · ");
};

/** Why a pair has its rating, from its WCM line: one sentence, or null when the
 *  line agrees on nothing. Pure. */
export function ratingLine(line: OrcidPersonRating["line"]): string | null {
  if (!line || (!line.unitMatches && !line.datesMatch)) return null;
  const { start, end, department, org } = line;
  const years =
    start !== null && end !== null
      ? start === end
        ? String(start)
        : `${start} to ${end}`
      : start !== null
        ? `from ${start}`
        : end !== null
          ? `until ${end}`
          : null;
  const what =
    line.unitMatches && line.datesMatch
      ? "Same department and dates"
      : line.unitMatches
        ? years
          ? "Same department, different dates"
          : "Same department, no dates listed"
        : department
          ? "Same dates, different department"
          : "Same dates, no department listed";
  // A title can carry the unit when the record names no department.
  return `${what}: ${[department ?? line.title ?? org, years].filter(Boolean).join(", ")}`;
}

export type OrcidNotInScholarsList = { rows: OrcidNotInScholarsRow[] };

/** A unit administrator's list (PR 3): only the people their units reach, only
 *  open pairs (a decided row carries the decider's CWID), and an active profile
 *  that also fits by name only: that CWID may be outside their units. */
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
        alsoFor: r.alsoFor.map((a) => ({ cwid: "", name: a.name })),
        rpm: null,
      })),
  };
}

export type OrcidNotInScholarsFilter = {
  kind: OrcidPersonKind | null;
  band: PersonBand | null;
};

export function matchesNotInScholarsFilter(
  r: Pick<OrcidNotInScholarsRow, "kind" | "rating">,
  f: OrcidNotInScholarsFilter,
): boolean {
  return (!f.kind || r.kind === f.kind) && (!f.band || r.rating?.band === f.band);
}

/** Can go in a bulk confirm, as far as the row itself says: rated Strong, not sent
 *  from Publication Manager, and no active profile fits the iD as well. The page
 *  also needs the pair open with no other iD competing. The server checks again
 *  (`assertPersonBulkConfirmable`). */
export const bulkReadyNotInScholars = (
  r: Pick<OrcidNotInScholarsRow, "kind" | "rating" | "alsoFor">,
) => r.rating?.band === "strong" && r.kind !== RECITER_PERSON_KIND && r.alsoFor.length === 0;

const bandRank = (r: OrcidNotInScholarsRow) =>
  r.rating ? ORCID_PERSON_BANDS.indexOf(r.rating.band) : ORCID_PERSON_BANDS.length;

/** Strong first and unrated last, then most shared papers, then by name. */
export function compareNotInScholars(a: OrcidNotInScholarsRow, b: OrcidNotInScholarsRow): number {
  return (
    bandRank(a) - bandRank(b) ||
    (b.rating?.shared ?? 0) - (a.rating?.shared ?? 0) ||
    (a.name ?? "\uffff").localeCompare(b.name ?? "\uffff") ||
    a.cwid.localeCompare(b.cwid) ||
    a.orcid.localeCompare(b.orcid)
  );
}
