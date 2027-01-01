/**
 * ORCID librarian queue (`/edit/orcid-queue`, docs/orcid-librarian-queue-spec.md):
 * the flag, the viewer predicate, the band vocabulary, the row types, and the
 * pure rules (v3: score, gap, competitor rules, search, sort) the page and the
 * routes share.
 *
 * 🔴 CLIENT-BUNDLED. `components/edit/orcid-queue.tsx` imports this module at
 * runtime, so it must never import `@/lib/db` or anything that builds a Prisma
 * client at module scope. The loaders and writers live in
 * `orcid-queue.server.ts` and take the client as a parameter.
 *
 * WHO. Librarians are superusers and see every scholar. An org-unit
 * administrator (Owner or Curator of a department, division, center or
 * institution) sees and decides only the scholars their units cover: the scope
 * is `OrcidQueueScope` in `orcid-queue.server.ts`, resolved from the session on
 * every read and write. Never a comms_steward, observer or content editor with
 * no unit grant, and never an impersonated decision (the routes refuse View as,
 * so `orcid_confirmed_by` is always the real person).
 */

import type { DataQualityFacets } from "@/lib/api/data-quality";
import { FUNDING_PARAM, type FundingFilter, parseFunding } from "@/lib/edit/funding-filter";
import { PUBLICATION_MANAGER_URL } from "@/lib/edit/request-a-change";

/** `ORCID_LIBRARIAN_QUEUE`: exactly "on" shows the page, the tab and the routes. */
export function isOrcidLibrarianQueueEnabled(): boolean {
  return process.env.ORCID_LIBRARIAN_QUEUE === "on";
}

/** `ORCID_IDS_TABS`: exactly "on" titles the page "ORCID iDs" and groups its
 *  modes into three tabs (To review, On file, Not in Scholars). Layout only:
 *  which views a viewer gets is still each view's own flag and permission. */
export function isOrcidIdsTabsEnabled(): boolean {
  return process.env.ORCID_IDS_TABS === "on";
}

/** `ORCID_COMPARE_VIEW`: exactly "on" shows the four-label evidence scale
 *  (Strong, Moderate, Thin, Conflicting) in place of the five band names, and
 *  the compare card. Server-side (reads env): the page hands the
 *  value to the client as the `compare` prop. Display only: the stored bands,
 *  every threshold and every filter are unchanged. */
export function isOrcidCompareViewEnabled(): boolean {
  return process.env.ORCID_COMPARE_VIEW === "on";
}

/** `ORCID_UNIT_ADMIN_FLAG`: exactly "on" gives a unit administrator "Flag for
 *  the library" where an iD is tied to someone outside their units. */
export function isOrcidUnitAdminFlagEnabled(): boolean {
  return process.env.ORCID_UNIT_ADMIN_FLAG === "on";
}

/** `ORCID_IDENTITY_DRAWER`: exactly "on" adds the identity drawer to a To
 *  review card the compare view takes (needs `ORCID_COMPARE_VIEW` too). */
export function isOrcidIdentityDrawerEnabled(): boolean {
  return process.env.ORCID_IDENTITY_DRAWER === "on";
}

/** The tab predicate AND the page gate: the same function (I2 parity). */
export function isOrcidQueueTabVisible(
  session: { isSuperuser: boolean; sensitiveDashboardsBlocked?: boolean },
  /** The viewer administers a department, division, center or institution. */
  adminsPeopleUnit = false,
): boolean {
  // A "View as" overlay started by an observer or content editor
  // (`sensitiveDashboardsBlocked`, lib/auth/effective-identity.ts) never opens
  // the queue through the person they are viewing as: it names candidate iDs
  // and who decided what. A superuser's overlay still does.
  if (session.sensitiveDashboardsBlocked === true) return false;
  return isOrcidLibrarianQueueEnabled() && (session.isSuperuser || adminsPeopleUnit);
}

/** The viewer holds a grant on a unit that covers PEOPLE: a department,
 *  division, center or institution (a core-only grant does not). Pure. */
export function adminsPeopleUnit(units: {
  departments: unknown[];
  divisions: unknown[];
  centers: unknown[];
  institutions: unknown[];
  /** Cornell colleges: their people, ORCID-only (`collegeReach`). */
  colleges?: unknown[];
}): boolean {
  return (
    units.departments.length +
      units.divisions.length +
      units.centers.length +
      units.institutions.length +
      (units.colleges?.length ?? 0) >
    0
  );
}

/** A unit administrator's "Every count is for …" line: the units picked in the
 *  filter bar, else every people unit they administer. Pure. */
export function orcidScopeLine(units: { name: string }[], picked: string[]): string {
  const names = picked.length > 0 ? picked : units.map((u) => u.name);
  const list =
    names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return picked.length === 0 && names.length > 1
    ? `Every count is for your ${names.length} units: ${list}.`
    : `Every count is for ${list}.`;
}

/** The filter bar's unit options for a unit administrator: their own units
 *  only. A division they administer on its own is listed like a department (the
 *  bar flattens both into one list); a department they administer keeps its
 *  divisions (the cascade). Pure. */
export function narrowQueueFacets(
  facets: DataQualityFacets,
  mine: { departments: string[]; divisions: string[]; centers: string[]; institutions: string[] },
): DataQualityFacets {
  const has = (prefix: string, codes: string[], value: string) =>
    codes.some((c) => value === `${prefix}:${c}`);
  return {
    ...facets,
    departments: facets.departments.flatMap((d) =>
      has("dept", mine.departments, d.value)
        ? [d]
        : d.divisions
            .filter((v) => has("div", mine.divisions, v.value))
            .map((v) => ({ ...v, divisions: [] })),
    ),
    centers: facets.centers.filter((c) => has("center", mine.centers, c.value)),
    institutions: facets.institutions.filter((i) => has("inst", mine.institutions, i.value)),
  };
}

/** etl/orcid-evidence's bands, strongest first. */
export const ORCID_QUEUE_BANDS = [
  "email_verified",
  "strong",
  "shared_only",
  "moderate",
  "weak",
] as const;
export type OrcidQueueBand = (typeof ORCID_QUEUE_BANDS)[number];

export const ORCID_QUEUE_BAND_LABEL: Record<OrcidQueueBand, string> = {
  email_verified: "Email verified",
  strong: "Strong",
  shared_only: "Shared papers",
  moderate: "Moderate",
  weak: "Weak",
};

/** `ORCID_COMPARE_VIEW`: the four-label scale over the same stored bands. Two
 *  bands share Strong and two share Moderate; the ones that got there another
 *  way carry a reason. A band alone cannot tell Thin from Conflicting
 *  (`weakKind` needs the name and the competitor), so it reads as both. */
export const ORCID_EVIDENCE_LABEL: Record<OrcidQueueBand, string> = {
  email_verified: "Strong",
  strong: "Strong",
  shared_only: "Moderate",
  moderate: "Moderate",
  weak: "Thin or Conflicting",
};
export const ORCID_EVIDENCE_REASON: Partial<Record<OrcidQueueBand, string>> = {
  email_verified: "verified email",
  shared_only: "shared papers, no institution",
};

/** A stored band's name where only the band is known (a filter option, a
 *  sentence): today's name, or with `compare` the four-label one and its
 *  reason, so two stored bands never read the same. Pure. */
export function bandLabel(band: OrcidQueueBand, compare = false): string {
  if (!compare) return ORCID_QUEUE_BAND_LABEL[band];
  const reason = ORCID_EVIDENCE_REASON[band];
  return reason ? `${ORCID_EVIDENCE_LABEL[band]} (${reason})` : ORCID_EVIDENCE_LABEL[band];
}

export function isOrcidQueueBand(v: unknown): v is OrcidQueueBand {
  return typeof v === "string" && (ORCID_QUEUE_BANDS as readonly string[]).includes(v);
}

/** v3: a band as a step on the 5-step "Match evidence" meter (Weak = 1). */
export function bandLevel(band: OrcidQueueBand): number {
  return ORCID_QUEUE_BANDS.length - bandRank(band);
}

/** v3: a competitor keeps an iD out of Strong and above, so meter steps 3–5
 *  are the ones it blocks. */
export const COMPETITOR_CAP_LEVEL = 2;

/** Where a candidate pair stands against what is on file. "On file" is
 *  `scholar.orcid` only: Scholars is the ORCID authority for its scholars, and
 *  every other system's iD (Publication Manager's admin field, WCM Identity) is a
 *  candidate. Pure. */
/** `orcid_dismissal.reason`: why an iD was ruled out for a scholar. */
export const ORCID_DISMISS_REASONS = [
  "not_this_person",
  "none_of_these",
  "other_confirmed",
  "removed",
  "duplicate_retired",
  "belongs_to_other",
] as const;
export type OrcidDismissReason = (typeof ORCID_DISMISS_REASONS)[number];
export const ORCID_DISMISS_REASON_LABEL: Record<OrcidDismissReason, string> = {
  not_this_person: "Not this person",
  none_of_these: "None of these",
  other_confirmed: "Another iD confirmed",
  removed: "Removed",
  duplicate_retired: "Retired: duplicate record of this scholar",
  belongs_to_other: "Belongs to another scholar",
};

export type PairState = "queue" | "on_file" | "dismissed" | "conflict";
export function pairState(orcid: string, held: string | null, dismissed: boolean): PairState {
  if (held === orcid) return "on_file";
  if (dismissed) return "dismissed";
  if (held !== null) return "conflict";
  return "queue";
}

/** v2.1: where a record's work stands in ReCiter for the scholar.
 *  `accepted` works are the scholar's and never reach the new-works preview
 *  (they count as shared); `pending` / `rejected` = ReCiter holds it for the
 *  scholar with that assertion; `not_retrieved` = a PMID ReCiter never
 *  retrieved for them; `not_in_pubmed` = a DOI that did not resolve to a PMID;
 *  `no_ids` = neither id (and no title match). */
export const RECITER_WORK_STATUSES = [
  "accepted",
  "pending",
  "rejected",
  "not_retrieved",
  "not_in_pubmed",
  "no_ids",
] as const;
export type ReciterWorkStatus = (typeof RECITER_WORK_STATUSES)[number];

export const RECITER_WORK_STATUS_LABEL: Record<ReciterWorkStatus, string> = {
  accepted: "Accepted in ReCiter",
  pending: "Pending in ReCiter",
  rejected: "Rejected in ReCiter",
  not_retrieved: "Not retrieved by ReCiter",
  not_in_pubmed: "Not in PubMed",
  no_ids: "No identifiers",
};

export function isReciterWorkStatus(v: unknown): v is ReciterWorkStatus {
  return typeof v === "string" && (RECITER_WORK_STATUSES as readonly string[]).includes(v);
}

export type OrcidQueueWork = {
  title: string | null;
  year: number | null;
  doi: string | null;
  pmid: string | null;
  source: string | null;
  /** The ORCID work's own link (v2; absent on rows a v1 run wrote). */
  url?: string | null;
  /** v2.1: the work's ReCiter status; null when ReCiter could not be read
   *  this run, absent on rows an earlier run wrote. */
  status?: ReciterWorkStatus | null;
};

/** `orcid_candidate.source` values, in the order the filter lists them. */
export const ORCID_CANDIDATE_SOURCES = [
  "rpm_inferred",
  "rpm_admin",
  "identity",
  "orcid_email",
  "orcid_works",
  "orcid_crossref",
  "orcid_doi_search",
  "orcid_name",
  "infoed_biosketch",
  "infoed_biosketch_name",
  "cornell_affiliation_manager",
  "web_page_seed",
  "authorship_byline",
  "rpm_proposal",
  "librarian_lookup",
  "unit_admin_flag",
] as const;
/** The source a librarian's "Send to the queue" writes from the look-up's person
 *  card. No weekly mirror owns it, so none prunes it. Its row's `source_detail`
 *  is the CWID of who added it and `synced_at` when: what its Undo checks. */
export const ORCID_LOOKUP_SOURCE = "librarian_lookup";
/** "Flag for the library": a unit administrator asks the librarians to look at
 *  an iD tied to someone outside their units. No mirror owns it, so none
 *  prunes it. `source_detail` is `<actor cwid>|<note>` (its Undo checks the
 *  actor; the note is what the librarians read). A lead, never a witness: it
 *  is no suggestion on the person's own page and no evidence for a verdict. */
export const ORCID_FLAG_SOURCE = "unit_admin_flag";
/** The flag's optional note: what fits `source_detail` (100) after the cwid. */
export const ORCID_FLAG_NOTE_MAX = 60;
/** The sources that are evidence: all but a flag, which only asks for a look
 *  and so never makes a pair look stronger (two sources, not name-only). Pure. */
export function evidenceSources<T extends string>(sources: readonly T[]): T[] {
  return sources.filter((s) => s !== ORCID_FLAG_SOURCE);
}

/** On a queue card whose evidence is the look-up's first look (`firstLook`). */
export const ORCID_FIRST_LOOK_QUEUE_NOTE =
  "First look from look-up. The weekly run will rate it.";
export type OrcidCandidateSource = (typeof ORCID_CANDIDATE_SOURCES)[number];

export const ORCID_SOURCE_LABEL: Record<OrcidCandidateSource, string> = {
  rpm_inferred: "Publication Manager inference",
  rpm_admin: "Entered in Publication Manager",
  identity: "WCM Identity",
  orcid_email: "ORCID email",
  orcid_works: "ORCID shared works",
  orcid_crossref: "Crossref deposit",
  orcid_doi_search: "ORCID search by DOI",
  orcid_name: "ORCID name only",
  infoed_biosketch: "NIH biosketch",
  infoed_biosketch_name: "NIH biosketch (name match)",
  cornell_affiliation_manager: "Cornell Affiliation Manager",
  web_page_seed: "Faculty web page publications",
  authorship_byline: "Publications waiting for review",
  rpm_proposal: "Sent from Publication Manager",
  librarian_lookup: "Added by a librarian from look-up",
  unit_admin_flag: "Flagged by a unit administrator",
};

/** `scholar.campus`: WCM, or Cornell Ithaca (Ithaca ORCID plan). */
export const ORCID_QUEUE_CAMPUSES = ["wcm", "ithaca"] as const;
export type OrcidQueueCampus = (typeof ORCID_QUEUE_CAMPUSES)[number];
export const ORCID_QUEUE_CAMPUS_LABEL: Record<OrcidQueueCampus, string> = {
  wcm: "Weill Cornell Medicine",
  ithaca: "Cornell Ithaca",
};

export function isOrcidCandidateSource(v: unknown): v is OrcidCandidateSource {
  return typeof v === "string" && (ORCID_CANDIDATE_SOURCES as readonly string[]).includes(v);
}

/** Which surname rule made the names agree (etl/orcid-evidence `surnameRule`):
 *  the same surname; the same once accents are folded; a shared token of a
 *  compound surname; the same once spaces and hyphens are removed. */
export type OrcidSurnameRule = "same" | "folded" | "compound_token" | "joined";

export const ORCID_SURNAME_RULE_LABEL: Record<OrcidSurnameRule, string> = {
  same: "same surname",
  folded: "same surname once accents are folded",
  compound_token: "a compound surname shares a part",
  joined: "same surname once spaces and hyphens are removed",
};

/** One institution fact: an ORCID affiliation and what it matched on our side
 *  (`wcm` = the inst_match rule; the rest are the scholar's own history). */
export type OrcidInstitutionPair = {
  orcid: {
    name: string;
    kind: "employment" | "education";
    start: number | null;
    end: number | null;
  };
  ours: { name: string; source: "wcm" | "education" | "appointment" | "identity" };
};

/** A degree on the record beside one of ours. */
export type OrcidDegreePair = {
  orcid: { name: string; title: string | null; end: number | null };
  ours: { degree: string; institution: string; year: number | null };
};
/** What the record's degrees say about ours (etl/orcid-evidence/degree-match.ts):
 *  one with our school, level and year, or a doctorate that is not ours. */
export type OrcidDegreeDetail = { match?: OrcidDegreePair; conflict?: OrcidDegreePair };

/** The record's works start too early for the scholar's degrees (`earlyWorksOf`):
 *  `year` is where they start, `before` the degree they are too far ahead of. Our own
 *  year is left out: the profile can hide it. */
export type OrcidEarlyWorks = { year: number; before: "first_degree" | "doctorate" };

/** Every education and job entry on an iD's public record. Shown, never scored. */
export type OrcidRecordAffiliations = {
  /** All of the record's entries; `entries` is capped. */
  total: number;
  entries: OrcidRecordAffiliation[];
};
export type OrcidRecordAffiliation = {
  name: string | null;
  kind: "employment" | "education";
  start: number | null;
  end: number | null;
  /** The job title, or on an education entry the degree and often its field. */
  title: string | null;
  department: string | null;
  /** The organization or site that wrote the entry, and the day (ISO). Absent when
   *  the record's holder wrote it. */
  added?: { by: string; on: string | null };
};

export type OrcidSharedPaper = {
  pmid: string;
  doi: string | null;
  title: string | null;
  year: number | null;
  journal: string | null;
};

export type OrcidBylineSource = "pubmed" | "crossref";

/** What on the bylines points the other way. */
export type OrcidBylineContests = {
  /** Papers ReCiter rejected for the scholar that print it there. */
  rejected: number;
  /** Other people (CWID or NetID) whose accepted papers print it on their byline, or
   *  who have it on file. Lower-case; `OUTSIDE_UNITS` stands in for each one
   *  outside a unit administrator's units, so the count holds. */
  otherHolders: string[];
  /** Other iDs on this scholar's accepted bylines. */
  otherIds: string[];
};

/** The accepted papers that print the iD next to the scholar's own name, and what
 *  on the bylines points the other way (etl/orcid-evidence/byline.ts). Everything
 *  but `papers` and the `uncounted` fields is what the band reads: PubMed alone while
 *  `ORCID_BYLINE_CROSSREF` is off, PubMed and Crossref when it is on. */
export type OrcidBylineDetail = OrcidBylineContests & {
  /** Newest first, capped; `total` + `uncounted` is the full count. `sources`: who
   *  prints the iD there; absent on an earlier run's row (PubMed). */
  papers: Array<OrcidSharedPaper & { sources?: OrcidBylineSource[] }>;
  total: number;
  /** Papers only Crossref prints the iD on, listed while `ORCID_BYLINE_CROSSREF` is
   *  off: not in `total`. Absent = 0. */
  uncounted?: number;
  /** What contests the iD only in Crossref, while `ORCID_BYLINE_CROSSREF` is off: shown,
   *  not read by the band. Absent = nothing. */
  uncountedContests?: OrcidBylineContests;
};

/** The accepted byline papers that may count toward the band: all of them, or none
 *  when anything on the bylines points the other way. Pure. */
export function bylineBandPapers(
  b: Omit<OrcidBylineDetail, "papers"> | null | undefined,
): number {
  return !b || b.rejected > 0 || b.otherHolders.length > 0 || b.otherIds.length > 0 ? 0 : b.total;
}

/** The byline papers Bulk review's byline route counts: `bylineBandPapers`, and
 *  none when Crossref alone contests the iD (`uncountedContests`, written while
 *  `ORCID_BYLINE_CROSSREF` is off). The band does not read that; an unreviewed
 *  bulk write does. Pure. */
export function bulkBylinePapers(
  b: Omit<OrcidBylineDetail, "papers"> | null | undefined,
): number {
  const u = b?.uncountedContests;
  return u && (u.rejected > 0 || u.otherHolders.length > 0 || u.otherIds.length > 0)
    ? 0
    : bylineBandPapers(b);
}

/** `orcid_candidate_evidence.evidence_detail`: the facts behind each chip,
 *  written by etl/orcid-evidence so the page never re-fetches ORCID. */
export type OrcidEvidenceDetail = {
  names: {
    orcid: { credit: string | null; given: string | null; family: string | null; other: string[] };
    givenAgrees: boolean;
    surnameRule: OrcidSurnameRule | null;
  };
  /** inst_match (`wcm`) and history_match pairs. */
  institutions: OrcidInstitutionPair[];
  /** What the record lists, matched or not. Absent on rows an earlier run wrote. */
  affiliations?: OrcidRecordAffiliations;
  /** Absent when the degrees say nothing either way, and on rows an earlier run wrote. */
  degrees?: OrcidDegreeDetail;
  /** A warning, never scored. Absent when the dates fit or either side has none, and on
   *  rows an earlier run wrote. */
  earlyWorks?: OrcidEarlyWorks;
  /** A cornell.edu address on the record (an inst_match fact on its own). */
  institutionEmail: string | null;
  /** The scholar's email the record lists as verified. */
  email: string | null;
  /** The shared papers (capped; `shared` is the full count). */
  shared: OrcidSharedPaper[];
  /** Absent on rows an earlier run wrote, or when reciterdb could not be read. */
  byline?: OrcidBylineDetail;
  competitors: {
    cwids: Array<{ cwid: string; shared: number; reason: "same_surname" | "same_id" }>;
    orcids: Array<{ orcid: string; shared: number | null }>;
  };
  /** `orcid_candidate.source` values for the pair at scoring time. */
  sources: string[];
  /** Works the non-publication filter dropped or collapsed. */
  worksDropped: number;
  /** v2.1: the new works by ReCiter status, and how the PMIDs were found.
   *  Absent on rows an earlier run wrote. */
  workStatus?: OrcidWorkStatusDetail;
  /** The pair's only candidate source is the ORCID name search (`isNameOnly`).
   *  Absent on rows an earlier run wrote. */
  nameOnly?: boolean;
  /** Papers carrying this iD that ReCiter rejected for the scholar: the
   *  `rpm_inferred` candidate row's `articles_rejected`. Absent on rows an
   *  earlier run wrote. */
  rpmRejected?: number;
  /** The title and department on a Cornell employment entry of the record,
   *  beside ours. Absent when no such entry carries either, and on rows an
   *  earlier run wrote. */
  titles?: OrcidTitleDetail;
  /** Our department or division, as we spell it, that a Cornell employment entry on the
   *  record names (`unitMatchOf`). Absent when none does, and on rows an earlier run
   *  wrote. */
  unitMatch?: string;
  /** Cornell Ithaca: the entry `unitMatch` was found on, as the record spells it (the
   *  two can differ in wording, `ithacaUnitMatchOf`). Absent otherwise. */
  unitEntry?: { kind: "employment" | "education"; department: string };
  /** The record lists a Weill Cornell line (not plain "Cornell"); `dates`: its start
   *  or end year is within one of an appointment of ours. Absent when it lists
   *  none, and on rows an earlier run wrote. */
  weillLine?: { dates: boolean };
  /** The record lists a line on the scholar's own campus: a Weill Cornell line for
   *  a WCM scholar, a plain Cornell line or public @cornell.edu email for an Ithaca
   *  one. Absent when it lists none, and on rows an earlier run wrote. */
  campusLine?: true;
  /** Cornell Ithaca, given names that differ: the surname agrees and the NetID's
   *  letters are the initials of the record's name (`netidFitsRecord`). Absent
   *  otherwise, and on rows an earlier run wrote. */
  netidFits?: true;
  /** ORCID records with the record's exact given + family name, itself included
   *  (`nameCount`); 1 = unique. Looked up only for pairs the unique-name rule could
   *  move. Absent when not looked up or the look-up failed. */
  nameCount?: number;
  /** The row is the look-up's first look, written by "Send to the queue" and not
   *  yet scored: no Identity institutions, bylines, same-surname scholars or
   *  ReCiter statuses. The weekly run's row replaces it and has no such key. */
  firstLook?: true;
};

/** `title_dept`: one employment entry's title AND department equal ours.
 *  `title`: an entry's title equals ours. Exact after normalization
 *  (etl/orcid-evidence/title-match.ts); the names are not part of it. */
export type OrcidTitleResult = "title_dept" | "title";

export type OrcidTitleDetail = {
  /** The entry compared: the one that matched best, else the first with a title. */
  orcid: { title: string | null; department: string | null; organization: string | null };
  /** `scholar.primary_title` and `scholar.primary_department` at scoring time. */
  ours: { title: string | null; department: string | null };
  result: OrcidTitleResult | null;
};

/** The pair was found by the ORCID name search and nothing else. Pure. */
export function isNameOnly(sources: readonly string[]): boolean {
  const own = evidenceSources(sources);
  return own.length > 0 && own.every((s) => s === "orcid_name");
}

export type OrcidWorkStatusDetail = {
  /** New works (not in the scholar's publications) per status; `accepted`
   *  is never here (accepted works are shared, see `acceptedInReciter`). */
  counts: Partial<Record<ReciterWorkStatus, number>>;
  /** New works whose status is unknown: a PMID when ReCiter was not read, or a
   *  DOI the PubMed lookup never answered (`pubmedUnknown`). */
  unknown: number;
  /** False when the run could not read ReCiter's assertions. */
  reciterRead: boolean;
  /** Record works ReCiter accepted for the scholar that our publications lack:
   *  counted as shared, not as new. */
  acceptedInReciter: number;
  /** Record works whose PMID came from the DOI lookup, or from a title match. */
  resolvedByDoi: number;
  resolvedByTitle: number;
  /** Record works with a DOI and no PMID the PubMed lookup never answered (an
   *  NCBI outage): neither resolved nor shown as not in PubMed. Absent on rows
   *  written before it existed. */
  pubmedUnknown?: number;
};

/** A work's link: PubMed when it has a PMID, else doi.org, else its own URL
 *  (https only: it comes from someone else's ORCID record). Null when it has
 *  none. Pure. */
export function workHref(w: {
  pmid?: string | null;
  doi?: string | null;
  url?: string | null;
}): string | null {
  if (w.pmid && /^\d+$/.test(w.pmid.trim()))
    return `https://pubmed.ncbi.nlm.nih.gov/${w.pmid.trim()}/`;
  // Each path segment encoded (old SICI DOIs carry `<`, `>`, `;`, `#`), the `/` kept.
  if (w.doi?.trim())
    return `https://doi.org/${w.doi.trim().split("/").map(encodeURIComponent).join("/")}`;
  const url = w.url?.trim();
  if (url && /^https:\/\//i.test(url)) {
    try {
      if (new URL(url).protocol === "https:") return url;
    } catch {
      // Not a URL: no link.
    }
  }
  return null;
}

/** An https origin (+ optional path) with no trailing slash, or null. Pure. */
function httpsBase(raw: string | null | undefined): string | null {
  const v = raw?.trim();
  if (!v) return null;
  try {
    const u = new URL(v);
    if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash) return null;
    return `${u.origin}${u.pathname}`.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

/** v2.1: Publication Manager's base URL for the queue's links, from
 *  `PUBLICATION_MANAGER_URL` (wired per env in cdk/lib/app-stack.ts), else the
 *  front door the rest of SPS links to (`request-a-change.ts`). https only:
 *  anything else falls back to the default. Server-side (reads env). */
export function publicationManagerBaseUrl(): string {
  return httpsBase(process.env.PUBLICATION_MANAGER_URL) ?? httpsBase(PUBLICATION_MANAGER_URL)!;
}

/** A scholar's Publication Manager curate page, or with `doi` its Add tab
 *  with that DOI filled in (`/curate/<uid>?add=external&doi=<doi>`, PM #1047),
 *  or with `pmid` its PubMed Add tab with that PMID searched
 *  (`/curate/<uid>?add=pubmed&pmid=<pmid>`, PM #1059).
 *  Null unless `base` is https. The uid and the DOI are URL-encoded. Pure. */
export function pmCurateHref(
  base: string | null | undefined,
  cwid: string,
  opts: { doi?: string | null; pmid?: string | null } = {},
): string | null {
  const b = httpsBase(base);
  const uid = cwid.trim();
  if (!b || !uid) return null;
  const href = `${b}/curate/${encodeURIComponent(uid)}`;
  const doi = opts.doi?.trim();
  if (doi) return `${href}?add=external&doi=${encodeURIComponent(doi)}`;
  const pmid = opts.pmid?.trim();
  return pmid && /^\d+$/.test(pmid) ? `${href}?add=pubmed&pmid=${pmid}` : href;
}

/** The queue's filter (v2 item 6/7): person type (`role_category`), unit
 *  (`dept:` / `div:` / `inst:` values, the `lib/edit/person-filter.ts`
 *  vocabulary) and candidate source. Empty = no filter on that facet. Applied
 *  on the server (it reads the person tables); v3's search, confidence,
 *  decision and possible-errors facets run in the browser over the summaries. */
export type OrcidQueueFilter = {
  types: string[];
  units: string[];
  sources: OrcidCandidateSource[];
  campuses: OrcidQueueCampus[];
  /** `nih`: the scholar's awards (`lib/edit/funding-filter.ts`); absent = everyone. */
  funding?: Exclude<FundingFilter, "all">;
};

export const EMPTY_ORCID_QUEUE_FILTER: OrcidQueueFilter = {
  types: [],
  units: [],
  sources: [],
  campuses: [],
};

/** Unit kinds the queue's filter takes. */
const QUEUE_UNIT = /^(dept|div|center|inst|college):[^\s]{1,64}$/;
const MAX_FILTER_VALUES = 50;

/** `type=…&unit=…&source=…`, sorted: "" for no filter. Pure. */
export function orcidQueueFilterKey(f: OrcidQueueFilter): string {
  const q = new URLSearchParams();
  for (const t of [...f.types].sort()) q.append("type", t);
  for (const u of [...f.units].sort()) q.append("unit", u);
  for (const s of [...f.sources].sort()) q.append("source", s);
  for (const c of [...f.campuses].sort()) q.append("campus", c);
  if (f.funding) q.set(FUNDING_PARAM, f.funding);
  return q.toString();
}

export function isEmptyOrcidQueueFilter(f: OrcidQueueFilter): boolean {
  return (
    f.types.length === 0 &&
    f.units.length === 0 &&
    f.sources.length === 0 &&
    f.campuses.length === 0 &&
    !f.funding
  );
}

/** `?type=…&unit=…&source=…` for the page's links. Pure. */
export function orcidQueueHref(basePath: string, f: OrcidQueueFilter): string {
  const key = orcidQueueFilterKey(f);
  return key ? `${basePath}?${key}` : basePath;
}

/**
 * The queue filter that selects the people `/edit/orcid-coverage` is showing.
 * `type` and `unit` are the same shared who-filter on both pages
 * (`lib/edit/person-filter.ts`: raw `role_category` values, `dept:` / `div:` /
 * `center:` / `inst:` units), so they carry over as they are, and so does the
 * funding filter (`nih`). Coverage's campus view maps to the queue's campus
 * filter (absent = WCM, `ithaca`, `all` = no narrowing). `unitMode` (coverage
 * with units on screen, picked or administered, counts every campus in those
 * units) leaves the campus open too. The coverage params arrive already cut to
 * the viewer's units, and the queue re-scopes from the session on every GET
 * (`orcidQueueScope`), so a unit outside the viewer's reach never widens
 * anything. Pure.
 */
export function orcidQueueFilterFromCoverage(
  params: {
    types: string[];
    units: string[];
    nih?: FundingFilter;
    campus?: "wcm" | "ithaca" | "all";
  },
  unitMode = false,
): OrcidQueueFilter {
  const campuses: OrcidQueueCampus[] = unitMode
    ? []
    : params.campus === "all"
      ? []
      : [params.campus === "ithaca" ? "ithaca" : "wcm"];
  return {
    types: [...params.types].filter((t) => t.length <= 72),
    units: params.units.filter((u) => QUEUE_UNIT.test(u)),
    sources: [],
    campuses,
    ...(params.nih && params.nih !== "all" ? { funding: params.nih } : {}),
  };
}

/** One candidate iD on a scholar's card. */
export type OrcidQueueRow = {
  cwid: string;
  orcid: string;
  band: OrcidQueueBand;
  /** queue = nothing on file; conflict = a DIFFERENT iD is on file (Replace);
   *  auto_confirmed = the iD the ETL email-confirmed (Undo); on_file = the iD on
   *  file as the Confirmed view shows it (never in the queue's own cards). */
  state: "queue" | "conflict" | "auto_confirmed" | "on_file";
  instMatch: boolean;
  historyMatch: boolean;
  emailVerified: boolean;
  nameAgrees: boolean;
  shared: number;
  competitor: boolean;
  competitors: Array<{
    /** null with `outOfScope`: never sent to a viewer who may not see them. */
    cwid: string | null;
    name: string | null;
    shared: number | null;
    reason: string | null;
    /** A unit administrator's card: this person is outside their units, so
     *  they are not named and nothing can be decided for them. */
    outOfScope?: true;
  }>;
  competitorOrcids: Array<{ orcid: string; shared: number | null }>;
  worksTotal: number;
  newWorks: number;
  newWorksSample: OrcidQueueWork[];
  /** `orcid_candidate.source` values for the pair, read live. */
  sources: OrcidCandidateSource[];
  /** authorship_byline only: where the iD was seen, as words that finish "The iD is
   *  printed …" (`orcid_candidate.source_detail`). Absent for every other pair. */
  sourceNote?: string | null;
  /** A unit administrator flagged the pair for the library (`unit_admin_flag`),
   *  with their note when they left one. Absent = not flagged. */
  flagged?: { note: string | null };
  /** The ETL's facts behind the evidence; null on a row a v1 run wrote. */
  detail: OrcidEvidenceDetail | null;
  /** Conflicts / email verified: the iD on file. */
  onFileOrcid: string | null;
  /** Already confirmed by the ETL from a verified email (shows Undo). */
  autoConfirmed: boolean;
};

/** How the iD on file got there: `scholar.orcid_confirm_method`, or `identity`
 *  (NULL method: an unconfirmed value WCM Identity's import wrote before Scholars
 *  became the authority). */
export type OrcidOnFileHow =
  | "self"
  | "proxy"
  | "librarian"
  | "unit_admin"
  | "email_verified"
  | "authenticated"
  | "identity";

export type OrcidOnFile = {
  orcid: string;
  how: OrcidOnFileHow;
  /** ISO time, when known (`orcid_confirmed_at`). */
  at: string | null;
  /** Who confirmed it: a cwid, or "ETL". */
  by: string | null;
  byName: string | null;
  /** The public name on the iD's ORCID record, read live; null when it is
   *  private or ORCID didn't answer. */
  name: string | null;
  /** Who alone may replace or remove it (the server refuses anyone else):
   *  `person`, an iD they vouched for; `librarian`, an email auto-confirm seen
   *  by a unit administrator. Absent = whoever may decide. */
  lockedTo?: "person" | "librarian";
};

/** One `orcid_dismissal` row as the card shows it. `reason`/`by` are null on
 *  rows from before v3 B1 the backfill could not match. */
export type OrcidRuledOut = {
  orcid: string;
  reason: OrcidDismissReason | null;
  keptOrcid: string | null;
  /** belongs_to_other: the scholar it was confirmed for, and their name. Both
   *  null with `otherOutOfScope` (outside a unit administrator's units). */
  otherCwid: string | null;
  otherName: string | null;
  otherOutOfScope?: true;
  by: string | null;
  byName: string | null;
  /** ISO. */
  at: string;
};

/** One scholar and every candidate iD for them, best first (v2 item 5). */
export type OrcidQueueCard = {
  cwid: string;
  /** The person's linked Cornell NetID, as on the summary. */
  netid?: string;
  slug: string | null;
  name: string;
  /** The names the ETL compared (fullName, preferredName), distinct. */
  scholarNames: string[];
  title: string | null;
  department: string | null;
  /** v3: the iD on file and where it came from; null when none. */
  onFile: OrcidOnFile | null;
  /** v3: the scholar's confirmed publications (ReCiter's, as Scholars holds them). */
  reciterTotal: number;
  candidates: OrcidQueueRow[];
  /** v3 B1: iDs already ruled out for this scholar, newest first. */
  ruledOut: OrcidRuledOut[];
  /** `ORCID_COMPARE_VIEW`, and only on a card `isCompareCard` takes. */
  facts?: OrcidCompareFacts;
  /** `ORCID_COMPARE_VIEW`, same cards: the evidence row of the iD on file, read
   *  by its key (this scholar, the iD on file now). Absent when there is no iD
   *  on file or the weekly run has not scored it. */
  onFileRow?: OrcidQueueRow;
  /** `ORCID_IDENTITY_DRAWER`, on the cards that carry `facts`. */
  identity?: OrcidIdentity;
};

/** `ORCID_IDENTITY_DRAWER`: who the scholar is, from Scholars' own tables, for
 *  the identity drawer. Only what the profile shows, except the email: this is
 *  the console, and the card is already scope-gated (Paul, 12-07). */
export type OrcidIdentity = {
  roleLabel: string | null;
  preferredName: string;
  fullName: string;
  email: string | null;
  /** Shown on the profile; current (no end date) first, then newest start. */
  appointments: Array<{
    title: string;
    organization: string;
    startYear: number | null;
    endYear: number | null;
    isPrimary: boolean;
  }>;
  /** Residency, fellowship and the like; the education hide rules apply. */
  training: Array<{
    type: string;
    institution: string;
    specialty: string | null;
    yearFrom: number | null;
    yearTo: number | null;
  }>;
  /** Top three research areas by score, as labels. */
  topics: string[];
  activeGrants: number;
  /** ISO: when an appointment or education row last changed (the ETL bumps
   *  `lastRefreshedAt` only on a change, so this is no "last read"); null = none. */
  identityChangedAt: string | null;
};

/** `ORCID_COMPARE_VIEW`: what Scholars holds about the scholar, for the
 *  compare card's "What we know" column. From Scholars' own tables. */
export type OrcidCompareFacts = {
  /** The year of the earliest appointment on the profile; null = none has a
   *  start date. */
  since: number | null;
  /** Where they were before: degree institutions and external appointments,
   *  distinct. The two Scholars tables the evidence run reads for a history
   *  match; ReCiter Identity's institutions are not here. */
  earlier: string[];
  degrees: Array<{ degree: string; institution: string; year: number | null }>;
  /** First and last year of the confirmed publications; null = none has one. */
  pubYears: [number, number] | null;
  /** By iD: every candidate on the card, and the iD on file when it is scored. */
  ids: Record<string, OrcidCompareIdFacts>;
};

export type OrcidCompareIdFacts = {
  /** How many of the iD's shared papers are confirmed publications of the
   *  scholar: the count that goes over `reciterTotal`. The evidence run's
   *  `shared` is wider (it takes unconfirmed authorships and papers ReCiter
   *  accepted that Scholars lacks). Null when the run stored only a capped
   *  list of the shared papers, so they cannot all be checked. */
  sharedConfirmed: number | null;
  /** ISO: when the pair entered the queue (null for an iD on file), and when
   *  it was last scored. */
  firstQueuedAt: string | null;
  scoredAt: string | null;
};

/** The compare card's cases: at least one candidate iD, every one of them open
 *  to a decision (nothing on file, or a different iD on file). A scholar with an
 *  email auto-confirmed iD, or with nothing left to decide, keeps today's card.
 *  Pure over the card as loaded: a decision made on the page does not change it. */
export function isCompareCard(card: { candidates: Array<Pick<OrcidQueueRow, "state">> }): boolean {
  return (
    card.candidates.length > 0 &&
    card.candidates.every((r) => r.state === "queue" || r.state === "conflict")
  );
}

/** Most other iDs one decision can also rule out (`dismissOthers`). */
export const ORCID_DISMISS_OTHERS_MAX = 20;

/** v3: one candidate in the scholar list, enough to score, sort and search. */
export type OrcidQueueSummaryCandidate = {
  orcid: string;
  band: OrcidQueueBand;
  shared: number;
  worksTotal: number;
  /** Works on the record not in the scholar's publications ("only on
   *  ORCID"); absent on summaries built before it was carried. */
  newWorks?: number;
  nameAgrees: boolean;
  competitor: boolean;
  /** `orcid_candidate.source` values for the pair (the How discovered counts). */
  sources: OrcidCandidateSource[];
  /** The record carries a Cornell or WCM affiliation or email (`inst_match`).
   *  Absent on summaries built before it was carried: read as true (the server
   *  floor decides). */
  instMatch?: boolean;
  /** Accepted papers that print the iD on the scholar's byline with nothing
   *  contesting it (`bulkBylinePapers`); carried for Strong pairs. Absent = 0. */
  bylinePapers?: number;
};

/** v3: one row of the scholar list. `candidates` best first; email
 *  auto-confirmed iDs are in it, flagged by `autoConfirmed`. */
export type OrcidQueueSummary = {
  cwid: string;
  /** The person's linked Cornell NetID (`lib/edit/linked-records.ts`): their
   *  Cornell record has no queue entry of its own. */
  netid?: string;
  /** `scholar.campus` (absent on summaries built before the Ithaca ORCID step). */
  campus?: OrcidQueueCampus;
  name: string;
  /** For Name A–Z: the last word of the scholar's full name. */
  surname: string;
  department: string | null;
  /** Raw `scholar.roleCategory`, for the Person type counts. */
  roleCategory?: string | null;
  /** The `unit` filter values this person matches (`dept:` / `div:` / `inst:` /
   *  `college:`, and `center:` in a unit administrator's queue), for those counts. */
  unitValues?: string[];
  candidates: OrcidQueueSummaryCandidate[];
  /** A different iD is on file: a possible error. */
  conflict: boolean;
  /** The ETL confirmed one of the scholar's iDs from a verified email. */
  autoConfirmed: boolean;
  /** ISO times the scholar's earliest and latest pair entered the queue
   *  (`orcid_pair_seen`); null when none is recorded (email-confirmed only). */
  firstQueuedAt: string | null;
  lastQueuedAt: string | null;
  /** v3 B2: decisions on file for the scholar (null = none): an iD ruled out
   *  by the scholar themselves or by staff (a librarian or proxy), an iD
   *  confirmed in the queue (`librarian`: by a librarian or a unit
   *  administrator), and the latest decision's ISO time. A scholar with
   *  no candidates left is listed for these alone. */
  decisions: { byScholar: boolean; byStaff: boolean; librarian: boolean; at: string | null } | null;
};

/** The server facets that count the queue. `unit` = departments, divisions,
 *  centers and colleges, which are OR'd as one group (`personFilterWhere`);
 *  institutions are their own, AND'd with it. */
export const ORCID_QUEUE_FACET_GROUPS = ["source", "campus", "type", "unit", "inst"] as const;
export type OrcidQueueFacetGroup = (typeof ORCID_QUEUE_FACET_GROUPS)[number];

/** `filter` without that facet's own pick, or null when it has none. Pure. */
export function withoutFacet(
  filter: OrcidQueueFilter,
  group: OrcidQueueFacetGroup,
): OrcidQueueFilter | null {
  if (group === "source") return filter.sources.length > 0 ? { ...filter, sources: [] } : null;
  if (group === "campus") return filter.campuses.length > 0 ? { ...filter, campuses: [] } : null;
  if (group === "type") return filter.types.length > 0 ? { ...filter, types: [] } : null;
  const units = filter.units.filter((u) => u.startsWith("inst:") !== (group === "inst"));
  return units.length < filter.units.length ? { ...filter, units } : null;
}

/** What a facet count reads of a summary: the rest of it (the list's own
 *  columns) is most of the bytes, and a second list must not double the page. */
export type OrcidQueueFacetSummary = Pick<
  OrcidQueueSummary,
  | "cwid"
  | "netid"
  | "name"
  | "campus"
  | "roleCategory"
  | "unitValues"
  | "conflict"
  | "autoConfirmed"
  | "decisions"
> & { candidates: Pick<OrcidQueueSummaryCandidate, "orcid" | "band" | "sources">[] };

/** Pure. */
export function facetSummary(s: OrcidQueueSummary): OrcidQueueFacetSummary {
  return {
    cwid: s.cwid,
    name: s.name,
    campus: s.campus,
    roleCategory: s.roleCategory,
    unitValues: s.unitValues,
    conflict: s.conflict,
    autoConfirmed: s.autoConfirmed,
    decisions: s.decisions,
    candidates: s.candidates.map(({ orcid, band, sources }) => ({ orcid, band, sources })),
  };
}

/** What the page hands the client: every scholar in the queue under the
 *  server-side filter. The selected scholar's card is fetched on demand
 *  (`GET /api/edit/orcid-queue/scholar`). */
export type OrcidQueueData = {
  summaries: OrcidQueueSummary[];
  filter: OrcidQueueFilter;
  /** The queue without one server facet's own pick, for that facet's counts; set
   *  only when that facet has a pick (`withoutFacet`). */
  facetSummaries?: Partial<Record<OrcidQueueFacetGroup, OrcidQueueFacetSummary[]>>;
  /** A unit administrator's queue: only the people in their units, one at a
   *  time (no Bulk review). Absent = every scholar (a superuser). */
  scoped?: true;
};

/** Band strength: 0 = strongest. Pure. */
export function bandRank(band: string): number {
  const i = (ORCID_QUEUE_BANDS as readonly string[]).indexOf(band);
  return i < 0 ? ORCID_QUEUE_BANDS.length : i;
}

/** Best candidate first: band, then shared papers, then name agreement. Pure. */
export function compareCandidates(
  a: Pick<OrcidQueueRow, "band" | "shared" | "nameAgrees" | "orcid">,
  b: Pick<OrcidQueueRow, "band" | "shared" | "nameAgrees" | "orcid">,
): number {
  return (
    bandRank(a.band) - bandRank(b.band) ||
    b.shared - a.shared ||
    Number(b.nameAgrees) - Number(a.nameAgrees) ||
    a.orcid.localeCompare(b.orcid)
  );
}

/** v3: a candidate's score: its meter step, plus the share of the record's
 *  works the scholar also holds (0–1) as a tie-break inside the step. Pure. */
export function candidateScore(
  c: Pick<OrcidQueueSummaryCandidate, "band" | "shared" | "worksTotal">,
): number {
  return bandLevel(c.band) + (c.worksTotal > 0 ? Math.min(1, c.shared / c.worksTotal) : 0);
}

/** v3 "Clearest winner": the best iD's lead over the next best. A scholar with
 *  one candidate leads by more than any pair can (+5). Pure. */
export function scholarGap(s: Pick<OrcidQueueSummary, "candidates">): number {
  const [a, b] = s.candidates;
  if (!a) return 0;
  return b ? candidateScore(a) - candidateScore(b) : candidateScore(a) + 5;
}

/** v3: which competitor rules fired on a row. 1: a same-surname scholar holds
 *  3+ of the record's papers; 2: the scholar has another plausible iD; 3: the
 *  iD is a candidate for another scholar too. Pure. */
export function competitorRules(
  r: Pick<OrcidQueueRow, "competitor" | "competitors" | "competitorOrcids">,
): Array<1 | 2 | 3> {
  if (!r.competitor) return [];
  const out: Array<1 | 2 | 3> = [];
  if (r.competitors.some((c) => c.reason !== "same_id")) out.push(1);
  if (r.competitorOrcids.length > 0) out.push(2);
  if (r.competitors.some((c) => c.reason === "same_id")) out.push(3);
  return out;
}

/** v3 search: name, CWID, linked Cornell NetID, or ORCID iD with or without dashes. Pure. */
export function matchesQueueSearch(
  s: Pick<OrcidQueueFacetSummary, "name" | "cwid" | "netid" | "candidates">,
  raw: string,
): boolean {
  const q = raw.trim().toLowerCase();
  if (!q) return true;
  if ([s.name, s.cwid, s.netid ?? ""].some((v) => v.toLowerCase().includes(q))) return true;
  const bare = q.replace(/[-\s]/g, "");
  return (
    bare.length > 0 &&
    s.candidates.some((c) => c.orcid.replace(/-/g, "").toLowerCase().includes(bare))
  );
}

export const ORCID_QUEUE_SORTS = [
  "strong",
  "gap",
  "oldest",
  "newest",
  "decided",
  "dept",
  "name",
  "cwid",
] as const;
export type OrcidQueueSort = (typeof ORCID_QUEUE_SORTS)[number];

export const ORCID_QUEUE_SORT_LABEL: Record<OrcidQueueSort, { label: string; hint: string }> = {
  strong: { label: "Strongest match", hint: "Easy confirmations first" },
  gap: { label: "Clearest winner", hint: "Biggest gap between the best and next-best iD" },
  oldest: { label: "Oldest in queue", hint: "Longest waiting first" },
  newest: { label: "Newest found", hint: "Most recently found iD first" },
  decided: { label: "Recently decided", hint: "Latest decision first" },
  dept: { label: "Department, then name", hint: "Work one department at a time" },
  name: { label: "Name A–Z", hint: "By surname" },
  cwid: { label: "CWID A–Z", hint: "Match against a list of CWIDs" },
};

/** v3: the scholar list's comparator for a sort. Ties fall back to the
 *  strongest match, then the cwid, so the order is stable. Pure. */
const byTime = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);

export function compareSummaries(sort: OrcidQueueSort) {
  const best = (s: OrcidQueueSummary) => (s.candidates[0] ? candidateScore(s.candidates[0]) : 0);
  const strong = (a: OrcidQueueSummary, b: OrcidQueueSummary) =>
    best(b) - best(a) || a.cwid.localeCompare(b.cwid);
  const byName = (a: OrcidQueueSummary, b: OrcidQueueSummary) =>
    a.surname.localeCompare(b.surname) || a.name.localeCompare(b.name) || strong(a, b);
  return (a: OrcidQueueSummary, b: OrcidQueueSummary): number => {
    if (sort === "gap") return scholarGap(b) - scholarGap(a) || strong(a, b);
    // ISO strings sort as times; a missing date sorts last either way.
    if (sort === "oldest")
      return byTime(a.firstQueuedAt ?? "~", b.firstQueuedAt ?? "~") || strong(a, b);
    if (sort === "newest")
      return byTime(b.lastQueuedAt ?? "", a.lastQueuedAt ?? "") || strong(a, b);
    if (sort === "decided")
      return byTime(b.decisions?.at ?? "", a.decisions?.at ?? "") || strong(a, b);
    if (sort === "dept")
      return (a.department ?? "￿").localeCompare(b.department ?? "￿") || byName(a, b);
    if (sort === "name") return byName(a, b);
    if (sort === "cwid") return a.cwid.localeCompare(b.cwid);
    return strong(a, b);
  };
}

/** The filter from page search params, lenient: unknown values are dropped,
 *  not refused (a mangled link narrows less, never errors). Pure. */
export function parseOrcidQueueFilter(
  raw: Record<string, string | string[] | undefined>,
): OrcidQueueFilter {
  const list = (k: string) => {
    const v = raw[k];
    return (Array.isArray(v) ? v : v === undefined ? [] : [v]).map((x) => x.trim()).filter(Boolean);
  };
  const uniq = <T extends string>(xs: T[]) => [...new Set(xs)].sort() as T[];
  const funding = parseFunding(list(FUNDING_PARAM)[0]);
  return {
    ...(funding === "all" ? {} : { funding }),
    types: uniq(list("type").filter((t) => t.length <= 72)).slice(0, MAX_FILTER_VALUES),
    units: uniq(list("unit").filter((u) => QUEUE_UNIT.test(u))).slice(0, MAX_FILTER_VALUES),
    sources: uniq(list("source").filter(isOrcidCandidateSource)),
    campuses: uniq(
      list("campus").filter((c): c is OrcidQueueCampus =>
        (ORCID_QUEUE_CAMPUSES as readonly string[]).includes(c),
      ),
    ),
  };
}

// ---------------------------------------------------------------------------
// Review throughput (bulk confirm, undo, Weak split)
// ---------------------------------------------------------------------------

/** How long a librarian can undo their own decision from the queue. After
 *  this, a confirmed iD comes off through the scholar's editor (Remove). */
export const ORCID_UNDO_WINDOW_MS = 15 * 60 * 1000;

/** Most pairs one bulk-confirm or undo request takes. */
export const ORCID_BULK_MAX = 100;
/** Cornell Ithaca iDs confirmed per Bulk review batch (Paul, 2026-11-19). */
export const ORCID_BULK_ITHACA_MAX = 100;

/** A Weak iD is one of two very different things: too little evidence to
 *  call (thin) or evidence that points away (conflicting: a competitor or a
 *  name that differs). Null for any other band. Pure. */
export function weakKind(c: {
  band: string;
  competitor: boolean;
  nameAgrees: boolean;
}): "thin" | "conflicting" | null {
  if (c.band !== "weak") return null;
  return c.competitor || !c.nameAgrees ? "conflicting" : "thin";
}

/** The tier as shown: the band label, with Weak split by `weakKind`. With
 *  `compare` (`ORCID_COMPARE_VIEW`) the four-label scale: Strong, Moderate,
 *  Thin, Conflicting. Pure. */
export function tierLabel(
  c: { band: OrcidQueueBand; competitor: boolean; nameAgrees: boolean },
  compare = false,
) {
  const k = weakKind(c);
  if (k === "conflicting") return "Conflicting";
  if (compare) return k === "thin" ? "Thin" : ORCID_EVIDENCE_LABEL[c.band];
  return k === "thin" ? "Thin evidence" : ORCID_QUEUE_BAND_LABEL[c.band];
}

/** The two routes through the WCM floor: the ORCID record (shared works and an
 *  institution match) or the bylines (the iD printed on the scholar's papers). */
export const ORCID_BULK_ROUTES = ["either", "record", "byline"] as const;
export type OrcidBulkRoute = (typeof ORCID_BULK_ROUTES)[number];
export const ORCID_BULK_ROUTE_LABEL: Record<OrcidBulkRoute, string> = {
  either: "Either",
  record: "ORCID record",
  byline: "Bylines",
};

/** The record route's shared works, and the byline route's accepted papers
 *  (lib/orcid/evidence-rules's MIN_BYLINE_STRONG). */
export const ORCID_BULK_MIN_SHARED = 3;
export const ORCID_BULK_MIN_BYLINE = 2;

/** Which routes a WCM pair passes the floor by. Shared by the browser rule and
 *  the server floor. Pure. */
export function bulkRoutes(c: { shared: number; instMatch?: boolean; bylinePapers?: number }): {
  record: boolean;
  byline: boolean;
} {
  return {
    record: c.shared >= ORCID_BULK_MIN_SHARED && c.instMatch !== false,
    byline: (c.bylinePapers ?? 0) >= ORCID_BULK_MIN_BYLINE,
  };
}

/** The adjustable part of the bulk-confirm rule. The fixed part: Strong, no
 *  competitor, nothing on file, not already decided, and one of the two routes
 *  (`bulkRoutes`). */
export type OrcidBulkRule = {
  /** ORCID record route: at least this many ORCID works also in ReCiter. */
  minShared: number;
  /** At most this many works only on ORCID (not in ReCiter). */
  maxOnlyOrcid: number;
  /** WCM: also take a scholar with more than one candidate iD, for their best
   *  one. Absent = one candidate iD only. */
  allowMultiple?: boolean;
  /** WCM: the route a pair must pass by. Absent = either. */
  passesBy?: OrcidBulkRoute;
};

export const ORCID_BULK_RULE_DEFAULT: OrcidBulkRule = {
  minShared: 5,
  maxOnlyOrcid: 1,
};

/** Cornell Ithaca sources a Strong pair can be bulk-confirmed from: Affiliation
 *  Manager, and the web-page inference (Paul, 2026-11-24). Shared by the browser
 *  rule and the server floor. */
export function isIthacaBulkSource(source: string): boolean {
  return source === "cornell_affiliation_manager" || source === "web_page_seed";
}

/** A pair that only the authorship_byline source names: the iD is printed on
 *  publications nobody has reviewed yet, so it is a lead to check by hand. Never
 *  bulk-confirmed and never auto-confirmed, whatever the ORCID record shows. Shared
 *  by the browser rule, the server floor and etl/orcid-evidence. */
export function isAuthorshipBylineOnly(sources: readonly string[]): boolean {
  const own = evidenceSources(sources);
  return own.length > 0 && own.every((s) => s === "authorship_byline");
}

/** Why a scholar can't be bulk-confirmed. The browser rule (`bulkBlocker`) gives
 *  all but the last three, the server floor (`bulkConfirmableMany`) those too.
 *  `shared` and `institution` name the record-route check that failed for a pair
 *  that also fails the byline route. */
export const ORCID_BULK_BLOCKER_LABEL = {
  multiple: "More than one candidate iD",
  on_file: "An iD is already on file",
  decided: "Already has a decision",
  competitor: "Another scholar or iD competes for the same papers",
  name: "The name on ORCID differs",
  ithaca_source: "Cornell Ithaca, not from Affiliation Manager or a faculty web page",
  review_only: "Found only on publications waiting for review",
  threshold: "Doesn't meet the Passes by, shared works or only on ORCID settings",
  shared: "Fewer than 3 shared works and fewer than 2 uncontested byline papers",
  institution:
    "No Cornell or WCM affiliation or email on the ORCID record, and fewer than 2 uncontested byline papers",
  reciter_unread: "Not yet checked against ReCiter",
  reciter_rejected: "ReCiter has a rejected paper from this ORCID record",
  other_scholar: "The iD is on file or suggested for another scholar",
  first_look: "A first look from look-up, not yet rated by the weekly run",
} as const;
export type OrcidBulkBlocker = "band" | keyof typeof ORCID_BULK_BLOCKER_LABEL;

export function isOrcidBulkBlocker(v: unknown): v is keyof typeof ORCID_BULK_BLOCKER_LABEL {
  return typeof v === "string" && Object.hasOwn(ORCID_BULK_BLOCKER_LABEL, v);
}

/** The scholar's best iD is in a band Bulk review takes: Strong, or (Cornell
 *  Ithaca, never auto-confirmed) Email verified. Pure. */
export function inBulkBand(s: OrcidQueueSummary): boolean {
  const band = s.candidates[0]?.band;
  return band === "strong" || (band === "email_verified" && s.campus === "ithaca");
}

/** The first reason the scholar doesn't qualify for bulk confirm under `rule`,
 *  or null. Pure over the summary; the server re-checks the fixed part
 *  (`assertBulkConfirmable`). */
export function bulkBlocker(s: OrcidQueueSummary, rule: OrcidBulkRule): OrcidBulkBlocker | null {
  const c = s.candidates[0];
  if (!c) return "decided";
  if (!inBulkBand(s)) return "band";
  if (s.conflict || s.autoConfirmed) return "on_file";
  const wcm = s.campus !== "ithaca";
  if (s.candidates.length !== 1 && !(wcm && rule.allowMultiple)) return "multiple";
  if (s.decisions) return "decided";
  if (c.competitor) return "competitor";
  if (!c.nameAgrees) return "name";
  if (isAuthorshipBylineOnly(c.sources)) return "review_only";
  // Cornell Ithaca: no SPS publications, so the work/source thresholds can't
  // apply. An email-verified pair qualifies (Ithaca is never auto-confirmed), and
  // a Strong one from an `isIthacaBulkSource`. The server floor does the rest; at
  // most ORCID_BULK_ITHACA_MAX per batch.
  if (!wcm)
    return c.band === "email_verified" || c.sources.some(isIthacaBulkSource)
      ? null
      : "ithaca_source";
  const routes = bulkRoutes(c);
  if (!routes.record && !routes.byline)
    return c.shared < ORCID_BULK_MIN_SHARED ? "shared" : "institution";
  // `minShared` narrows the record route only: byline papers stand on their own.
  const by = rule.passesBy ?? "either";
  const record = routes.record && by !== "byline" && c.shared >= rule.minShared;
  const byline = routes.byline && by !== "record";
  return (record || byline) && onlyOnOrcid(c) <= rule.maxOnlyOrcid ? null : "threshold";
}

/** The scholar qualifies for bulk confirm under `rule`. Pure. */
export function bulkEligible(s: OrcidQueueSummary, rule: OrcidBulkRule): boolean {
  return bulkBlocker(s, rule) === null;
}

/** Works on the ORCID record that are not in ReCiter. Pure. */
export function onlyOnOrcid(c: { newWorks?: number; worksTotal: number; shared: number }): number {
  return c.newWorks ?? Math.max(0, c.worksTotal - c.shared);
}

/** Stands in for a person outside a unit administrator's units wherever a
 *  list of cwids keeps its length (`byline.otherHolders`). */
export const OUTSIDE_UNITS = "(outside your units)";

/** "abc1234, def5678, 2 people outside your units": a holder list for display. */
export function holderList(holders: readonly string[]): string {
  const named = holders.filter((h) => h !== OUTSIDE_UNITS);
  const n = holders.length - named.length;
  return [
    ...named,
    ...(n > 0 ? [n === 1 ? "someone outside your units" : `${n} people outside your units`] : []),
  ].join(", ");
}

/** Why the iD on file can't be replaced here (`OrcidOnFile.lockedTo`), or null. */
export function replaceLockedLine(onFile: OrcidOnFile | null): string | null {
  if (onFile?.lockedTo === "person")
    return "The person confirmed the iD on file themselves. It can't be replaced here.";
  if (onFile?.lockedTo === "librarian")
    return "The iD on file was confirmed from a verified email. Only a librarian can replace it.";
  return null;
}
