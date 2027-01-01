/**
 * ORCID candidate evidence → `orcid_candidate_evidence`, for the librarian queue
 * (`/edit/orcid-queue`, docs/orcid-librarian-queue-spec.md). Weekly, right after
 * `etl:orcid-registry`.
 *
 * Population: every distinct (cwid, orcid) in `orcid_candidate` (all sources)
 * for an active scholar, minus pairs in `orcid_dismissal`, minus pairs already
 * on file in `scholar.orcid` (an `rpm_admin` or `identity` iD is a candidate like
 * any other: Scholars is the authority). Each iD's public `/record` is fetched
 * ONCE and shared by every scholar it is a candidate for. With
 * `ORCID_EVIDENCE_ON_FILE` exactly "on", each scholar's iD on file is scored as
 * well (same facts, same band) and written with `on_file = true`, for the queue's
 * Confirmed view; those rows are left out of every count, log and check below, of
 * `orcid_pair_seen` and of the auto-confirm. Per pair:
 *
 *   - `email_verified` — a public email on the record with `verified: true`
 *                        equals the scholar's `email` (case-insensitive).
 *   - `inst_match`     — an employment or education organization names
 *                        "Cornell" (which covers the WCM `orgPhrase`), or carries
 *                        the WCM ROR id, or any public email is on cornell.edu.
 *   - `history_match`  — (v2) an employment or education organization matches an
 *                        institution in the scholar's own history: ASMS degrees
 *                        (`education`), external positions (`profile_appointment`,
 *                        category EXTERNAL), ReCiter Identity `institutions`
 *                        (DynamoDB, one Scan per run). `institution-match.ts`.
 *   - `name_agrees`    — `givenNamesAgree` (the registry's full-given-name
 *                        guard) AND `surnamesAgree` (see below).
 *   - `shared`         — distinct scholar papers the record's works also carry,
 *                        by PMID or DOI, a paper with both counted once
 *                        (`sharedPapers`, the registry's own count).
 *   - `competitor`     — another active scholar with the same surname key holds
 *                        ≥3 of the record's papers this scholar does not; or
 *                        another candidate iD of this scholar shares ≥3; or the
 *                        same iD is a candidate for another scholar who shares ≥3.
 *   - byline papers    — the accepted papers that print the iD next to the
 *                        scholar's own name (PubMed's ORCID on the author entry
 *                        ReCiter marks as the scholar, or Crossref's where PubMed
 *                        has none, `byline.ts`). Always in
 *                        `evidence_detail.byline`; they count toward the band only
 *                        when `ORCID_BYLINE_BAND` is exactly "on", otherwise the
 *                        run logs the moves they would make. None count when a
 *                        rejected paper carries the iD, another person's accepted
 *                        byline does (or has it on file), or this scholar's
 *                        accepted bylines carry a second iD. Crossref's part
 *                        (papers and contests alike) reaches the band only when
 *                        `ORCID_BYLINE_CROSSREF` is exactly "on"; otherwise its
 *                        papers are listed and the run logs the moves.
 *   - `band`           — `bandOf`, first match wins: email_verified, strong,
 *                        shared_only, moderate, weak. The institutional condition
 *                        is `inst_match OR history_match` (v2, decision C) only
 *                        when `ORCID_HISTORY_BAND` is exactly "on"; otherwise
 *                        `inst_match` alone, and the run logs how many rows the
 *                        history term would move (spec Phasing step 2: persist
 *                        history_match, compare band counts, then switch).
 *   - feedback rules   — three rules from the decisions made in the queue so
 *                        far (spec, "Scoring from feedback"), each behind its
 *                        own flag, exactly "on". Off: the facts are still
 *                        written to `evidence_detail` (`nameOnly`,
 *                        `rpmRejected`, `titles`) and the run logs the band
 *                        moves the rule would make. None of them raises a band.
 *                        `ORCID_NAME_ONLY_CAP`: a pair found by the ORCID name
 *                        search alone, with fewer than 3 shared papers, no
 *                        uncontested byline paper and no verified email, is
 *                        Weak. `ORCID_RPM_REJECTED_CONTESTS`: a pair whose
 *                        `rpm_inferred` candidate row has a rejected paper is
 *                        never Strong or Shared papers only.
 *                        `ORCID_TITLE_SIGNAL`: a Cornell employment entry whose
 *                        title AND department equal ours (`title-match.ts`),
 *                        on a record whose name agrees, exempts the pair from
 *                        the name-only cap; that is its only effect.
 *
 * Works (v2 item 3): every record's works go through `filterPublicationWorks`
 * (`work-filter.ts`) first — figures, data sets, posters and the like are
 * dropped and preprint versions collapsed — so `works_total`, `new_works`, the
 * sample and `shared` all count publications only. Each row also carries
 * `evidence_detail` (v2 item 2): the matched institution pairs, the verified
 * email, the shared papers (title, year, journal from our publications), the
 * competitor detail, both names and the surname rule, and the pair's sources.
 *
 * v2.1: PMIDs and ReCiter status. Every work with a DOI but no PMID goes through
 * the DOI → PMID lookup (`pubmed-resolve.ts`: the PMC ID converter, then PubMed
 * `[aid]`; a DOI no lookup answered, as in an NCBI outage, gets status unknown,
 * not `not_in_pubmed`, and the run goes on), and a
 * work with neither id is matched by exact normalized title + year ±1 against
 * the scholar's own publications. Then ReCiter's assertions for the scholar
 * (reciterdb `person_article.userAssertion`, read for the record's PMIDs only):
 * a work ReCiter ACCEPTED counts as shared even when our publications lack it,
 * and every new work carries its status (`pending`, `rejected`,
 * `not_retrieved`, `not_in_pubmed`, `no_ids`) in the sample, with per-status
 * counts in `evidence_detail.workStatus`. reciterdb unreachable = statuses
 * unknown, never a failed run.
 *
 * Then the email auto-confirm: each `email_verified` row whose scholar has no
 * iD on file gets `scholar.orcid` + `orcid_confirmed_at` + method
 * `email_verified` + `orcid_confirmed_by = "ETL"` and an
 * `orcid_email_autoconfirm` audit row, one transaction each. Behind
 * `ORCID_EMAIL_AUTOCONFIRM` (exactly "on" writes; anything else logs the
 * would-confirm count and cwids). Never overwrites a non-null `scholar.orcid`
 * (the write is `WHERE orcid IS NULL`), never confirms a dismissed pair, and
 * skips a scholar with two verified-email iDs or an iD another scholar holds.
 * `etl:orcid-push` then carries it to Identity like any other `scholar.orcid`.
 *
 * Same mirror contract as `etl/orcid-registry`: full replace per run (upsert,
 * then delete rows this run did not compute), refuse to write an empty set,
 * fail loud on a 401/403 from ORCID or more than RECORD_FAIL_SHARE of the
 * `/record` calls failing (a single dead iD just has no row until a re-run).
 * WCM only: nothing here reads a cwid's shape.
 *
 * Usage: `npm run etl:orcid-evidence [-- --dry-run]` (weekly; the SOURCES task
 * family since v2.1, for its reciterdb credentials — HTTPS to ORCID and NCBI,
 * Aurora, reciterdb, plus the Identity table Scan on the shared task role).
 * Env: `ORCID_CLIENT_ID` / `ORCID_CLIENT_SECRET` (optional, anonymous otherwise),
 * `ORCID_EMAIL_AUTOCONFIRM`, `ORCID_HISTORY_BAND`, `ORCID_BYLINE_BAND`,
 * `ORCID_BYLINE_CROSSREF`, `ORCID_NAME_ONLY_CAP`, `ORCID_RPM_REJECTED_CONTESTS`,
 * `ORCID_TITLE_SIGNAL`, `SCHOLARS_IDENTITY_TABLE` + AWS region (the Identity
 * Scan, as etl/identity; a failed Scan logs and the run goes on without that
 * source — a missing source can only lower a band, never raise one),
 * `NCBI_API_KEY` (optional, raises the NCBI rate limit), `SCHOLARS_RECITERDB_*`
 * (the ReCiter assertions and byline iDs; unset or unreachable = statuses unknown
 * and no byline papers),
 * `ORCID_EVIDENCE_DRY_RUN=1`, `ORCID_EVIDENCE_MAX_RECORDS=<n>` (local smoke:
 * truncates the iD list and FORCES a dry run — the delete pass would otherwise
 * remove every row the sample did not cover).
 */
import { db } from "../../lib/db";
import { Prisma } from "@/lib/generated/prisma/client";
import { appendAuditRow } from "@/lib/edit/audit";
import { withEtlRun } from "@/lib/etl-run";
import {
  buildNameIndex,
  fold,
  givenNamesAgree,
  loadScholarWorkIds,
  sharedPapers,
  type ScholarWorkIndex,
} from "@/etl/orcid-registry/index";
import { fetchRecord, initOrcidAuth, nameCount } from "@/etl/orcid-registry/orcid-api";
import { OrcidDeprecatedError, OrcidHttpError } from "@/lib/orcid/api-types";
import {
  bylineBandPapers,
  isAuthorshipBylineOnly,
  isNameOnly,
  type OrcidBylineDetail,
  type OrcidEvidenceDetail,
  type OrcidInstitutionPair,
  type OrcidSharedPaper,
  type OrcidWorkStatusDetail,
  type ReciterWorkStatus,
} from "@/lib/edit/orcid-queue";
import { candidatesByPerson, linkedNetids } from "@/lib/edit/linked-records";
import { lastNameKey } from "@/lib/last-name-key";
import { closeReciterPool, withReciterConnection } from "@/lib/sources/reciterdb";

import {
  bylineFactsOf,
  contestsBeyond,
  heldByOrcid,
  indexBylines,
  type BylineIndex,
  type BylineRow,
} from "./byline";
import { loadIdentityInstitutions } from "./identity-institutions";
import {
  historyMatches,
  type HistoryInstitution,
} from "@/lib/orcid/institution-match";
import { ratePeople } from "./former";
import { createPmidResolver, normalizeDoi } from "./pubmed-resolve";
import { degreeDetailOf, earlyWorksOf, type OwnDegree } from "./degree-match";
import { ithacaUnitMatchOf, titleDetailOf, unitMatchOf } from "./title-match";
import {
  bandOf,
  instMatchFacts,
  isWeillCornellOrg,
  MIN_SHARED,
  nameAgrees,
  nameDisagrees,
  netidFitsRecord,
  recordAffiliations,
  recordFacts,
  recordFamilyName,
  surnameRule,
  verifiedEmailOf,
  type Band,
  type BandInput,
  type NamedScholar,
  type NewWork,
  type RecordFacts,
  type WorkFact,
} from "@/lib/orcid/evidence-rules";

const BATCH = 500;
const MIRROR_BATCH = 100;
/** reciterdb `person_article` reads: scholars, and PMIDs, per query. */
const RECITER_CWID_BATCH = 200;
const RECITER_PMID_BATCH = 2000;
const NEW_WORKS_SAMPLE = 5;
const ORCID_PATTERN = /^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/;
/** 82,430 byline rows on 2026-11-23; half of that is a short read. */
const BYLINE_ROW_FLOOR = 40_000;
/** Crossref slots ANSWERED, with or without an iD: about 306,000 when the backfill is
 *  done. Backstop for a short `scholar_active`, which would shrink the share below. */
const CROSSREF_ANSWERED_FLOOR = 280_000;
/** Slots still to be answered, as a share of all. A missing one can be the rejected
 *  paper that contests an iD. A few DOIs never have a Crossref record (0.4% on
 *  2026-11-25, the backfill half done). */
const CROSSREF_DUE_SHARE = 0.02;
/** The collector runs nightly: older than this and it has stopped. */
const CROSSREF_MAX_AGE_HOURS = 7 * 24;
const BYLINE_QUERY_TIMEOUT_MS = 300_000;
/** Shared papers kept in `evidence_detail` (the `shared` column has the full count). */
export const SHARED_DETAIL_CAP = 100;
/** Same outage rule as the registry's `/works` step. */
const RECORD_FAIL_SHARE = 0.02;
const RECORD_FAIL_FLOOR = 2;
/** `orcid_confirmed_by` for an email auto-confirm, and its audit actor. */
export const ETL_ACTOR = "ETL";

export {
  BANDS,
  bandOf,
  instMatchFacts,
  isEmailVerified,
  isInstMatch,
  MIN_SHARED,
  nameAgrees,
  nameDisagrees,
  recordAffiliations,
  recordFacts,
  recordFamilyName,
  surnameRule,
  surnamesAgree,
  surnameTokens,
  verifiedEmailOf,
  type Band,
  type BandInput,
  type NewWork,
  type RecordFacts,
} from "@/lib/orcid/evidence-rules";

/** ReCiter's assertion on a (scholar, PMID), as `person_article` holds it. */
export type ReciterAssertion = "ACCEPTED" | "REJECTED" | "PENDING";

/** `person_article.userAssertion` → our three values: ACCEPTED, REJECTED, and
 *  anything else on a row ReCiter holds (NULL, 'NULL', PENDING) = pending. Pure. */
export function reciterAssertionOf(raw: unknown): ReciterAssertion {
  const v = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  return v === "ACCEPTED" ? "ACCEPTED" : v === "REJECTED" ? "REJECTED" : "PENDING";
}

/** A new work's ReCiter status for the scholar. `assertions` is the scholar's
 *  PMID → assertion map; null/undefined = ReCiter was not read, so a PMID's
 *  status is unknown (null). A DOI-only work the PubMed lookup never answered
 *  (`pubmedUnknown`) is unknown too. Pure. */
export function reciterStatusOf(
  w: Pick<WorkFact, "pmid" | "doi" | "pubmedUnknown">,
  assertions: ReadonlyMap<string, ReciterAssertion> | null | undefined,
): ReciterWorkStatus | null {
  if (!w.pmid) return w.doi ? (w.pubmedUnknown ? null : "not_in_pubmed") : "no_ids";
  if (!assertions) return null;
  const a = assertions.get(w.pmid);
  if (a === "ACCEPTED") return "accepted";
  if (a === "REJECTED") return "rejected";
  if (a === "PENDING") return "pending";
  return "not_retrieved";
}

/** Works on the record that are not in the scholar's publications (by any of
 *  their ids): the count, a sample (newest first) with each work's ReCiter
 *  status, and the per-status counts. Pure. */
export function newWorksOf(
  facts: Pick<RecordFacts, "works">,
  mine: Map<string, string> | undefined,
  assertions?: ReadonlyMap<string, ReciterAssertion> | null,
): {
  total: number;
  count: number;
  sample: NewWork[];
  counts: OrcidWorkStatusDetail["counts"];
  unknown: number;
} {
  const fresh = facts.works.filter((w) => ![...w.ids].some((k) => mine?.has(k)));
  const counts: OrcidWorkStatusDetail["counts"] = {};
  let unknown = 0;
  for (const w of fresh) {
    const st = reciterStatusOf(w, assertions);
    if (st === null) unknown++;
    else counts[st] = (counts[st] ?? 0) + 1;
  }
  const sample = [...fresh]
    .sort((a, b) => (b.year ?? 0) - (a.year ?? 0))
    .slice(0, NEW_WORKS_SAMPLE)
    .map(({ title, year, doi, pmid, source, url, pubmedUnknown }) => ({
      title,
      year,
      doi,
      pmid,
      source,
      url,
      status: reciterStatusOf({ pmid, doi, pubmedUnknown }, assertions),
    }));
  return { total: facts.works.length, count: fresh.length, sample, counts, unknown };
}

/** The DOIs to look up: every DOI of a work that has no PMID. Normalized,
 *  distinct. Pure. */
export function doisToResolve(facts: Iterable<Pick<RecordFacts, "works">>): string[] {
  const out = new Set<string>();
  for (const f of facts)
    for (const w of f.works) {
      if ([...w.ids].some((k) => k.startsWith("pmid:"))) continue;
      for (const k of w.ids) {
        const d = k.startsWith("doi:") ? normalizeDoi(k.slice(4)) : null;
        if (d) out.add(d);
      }
    }
  return [...out];
}

/** The record with each DOI-only work given the PMID its DOI resolved to
 *  (`resolved`: normalized DOI → PMID, or null = looked up and not in PubMed;
 *  a DOI the lookup never answered is absent), in the work's ids, `pmid` and
 *  the record's `workIds`. A work whose DOIs resolve to two PMIDs stays
 *  unresolved; one none of whose DOIs was answered is marked `pubmedUnknown`.
 *  Pure. */
export function withResolvedPmids<F extends Pick<RecordFacts, "works" | "workIds">>(
  f: F,
  resolved: ReadonlyMap<string, string | null>,
): F {
  let changed = false;
  const works = f.works.map((w) => {
    if ([...w.ids].some((k) => k.startsWith("pmid:"))) return w;
    const dois = [...w.ids]
      .filter((k) => k.startsWith("doi:"))
      .map((k) => normalizeDoi(k.slice(4)) ?? "");
    if (dois.length > 0 && !dois.some((d) => resolved.has(d))) {
      changed = true;
      return { ...w, pubmedUnknown: true as const };
    }
    const hits = new Set(dois.map((d) => resolved.get(d)).filter((p): p is string => !!p));
    if (hits.size !== 1) return w;
    const pmid = [...hits][0]!;
    changed = true;
    return { ...w, pmid, ids: new Set([...w.ids, `pmid:${pmid}`]), resolvedBy: "doi" as const };
  });
  if (!changed) return f;
  const workIds = new Set(f.workIds);
  for (const w of works) for (const k of w.ids) workIds.add(k);
  return { ...f, works, workIds };
}

/** Normalized titles that name a kind of item, not a paper: a scholar's one
 *  "Letter to the editor" is no evidence that a homonym's is the same work. */
const GENERIC_TITLES: readonly RegExp[] = [
  /^(letters?|correspondence) (to|from) (the )?editors?$/,
  /^((authors?|author s|editors?|editor s) )?((re|in) )?(reply|replies|response|responses|answer|rebuttal|comments?|notes?)( (to|on|by|from|regarding))?( (the|a|an))?( (authors?|author s|editors?|editor s))?( (letters?|comments?|commentary|editorial|correspondence))?( (to|on|by|from))?( (the|a|an))?( (editors?|authors?|editorial|letter|comment|commentary))?$/,
  /^(invited |editorial )?(editorial|commentary|comment|editorial comment|perspective)$/,
  /^(erratum|errata|correction|corrigendum|retraction|retraction notice|expression of concern|notice of retraction)$/,
];

/** A title as the v2.1 title match compares it: HTML tags removed, accents
 *  folded, lowercased, punctuation to spaces. Null under 20 characters or for
 *  a generic correspondence title (`GENERIC_TITLES`): too generic to match on. Pure. */
export function titleMatchKey(title: string | null | undefined): string | null {
  if (!title) return null;
  const k = fold(title.replace(/<[^>]*>/g, " "))
    .toLowerCase()
    .replace(/&[a-z]+;|&#\d+;/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  return k.length >= 20 && !GENERIC_TITLES.some((re) => re.test(k)) ? k : null;
}

export type ScholarTitle = { pmid: string; title: string | null; year: number | null };

/** The scholar's PMID whose title equals the work's (normalized, exact) with
 *  publication years at most one apart, for a work with NO id. Null when none,
 *  when two papers match, or when either year is missing. Pure. */
export function matchByTitle(
  w: Pick<WorkFact, "ids" | "title" | "year">,
  pubs: readonly ScholarTitle[] | undefined,
): string | null {
  if (w.ids.size > 0 || w.year === null || !pubs) return null;
  const key = titleMatchKey(w.title);
  if (!key) return null;
  const hits = new Set(
    pubs
      .filter(
        (p) => p.year !== null && Math.abs(p.year - w.year!) <= 1 && titleMatchKey(p.title) === key,
      )
      .map((p) => p.pmid),
  );
  return hits.size === 1 ? [...hits][0]! : null;
}

/** The work index with each scholar's ReCiter-ACCEPTED PMIDs added (a paper
 *  ReCiter accepted is the scholar's even when our publications lack it), and
 *  how many it added per lowercase cwid. Pure. */
export function withReciterAccepted(
  works: ScholarWorkIndex,
  reciter: ReadonlyMap<string, ReadonlyMap<string, ReciterAssertion>>,
): { works: ScholarWorkIndex; added: Map<string, Set<string>> } {
  const out: ScholarWorkIndex = new Map(works);
  const added = new Map<string, Set<string>>();
  const cwidOf = new Map([...works.keys()].map((c) => [c.toLowerCase(), c]));
  for (const [lower, assertions] of reciter) {
    const cwid = cwidOf.get(lower) ?? lower;
    let mine = out.get(cwid);
    for (const [pmid, a] of assertions) {
      if (a !== "ACCEPTED" || mine?.has(`pmid:${pmid}`)) continue;
      if (!mine || mine === works.get(cwid)) out.set(cwid, (mine = new Map(mine ?? [])));
      mine.set(`pmid:${pmid}`, pmid);
      added.set(lower, (added.get(lower) ?? new Set()).add(pmid));
    }
  }
  return { works: out, added };
}

/** The three competitor rules for one (cwid, orcid) pair. Pure.
 *   1. another scholar with the same surname key holds ≥3 of the record's
 *      papers that are NOT in this scholar's publications;
 *   2. another candidate iD of this scholar has `shared` ≥3 — or could not be
 *      scored (`shared: null`, its `/record` fetch failed), which counts as a
 *      competitor so a degraded run never lifts a pair into a confirmable band;
 *   3. the same iD is a candidate for another scholar whose `shared` is ≥3. */
export function findCompetitors(args: {
  cwid: string;
  workIds: Set<string>;
  mine: Map<string, string> | undefined;
  sameSurname: Array<{ cwid: string; works: Map<string, string> | undefined }>;
  otherIds: Array<{ orcid: string; shared: number | null }>;
  otherHolders: Array<{ cwid: string; shared: number }>;
}): {
  competitor: boolean;
  cwids: string[];
  orcids: string[];
  /** v2: who and why, for the evidence detail. `shared` is K: the record's
   *  papers the other scholar holds (rule 1: that this scholar lacks), or the
   *  other iD's shared count (null = its fetch failed). */
  detail: OrcidEvidenceDetail["competitors"];
} {
  const minePmids = new Set(args.mine?.values() ?? []);
  const cwids = new Map<string, { shared: number; reason: "same_surname" | "same_id" }>();
  for (const s of args.sameSurname) {
    if (s.cwid === args.cwid) continue;
    const theirs = [...sharedPapers(args.workIds, s.works)].filter((p) => !minePmids.has(p));
    if (theirs.length >= MIN_SHARED)
      cwids.set(s.cwid, { shared: theirs.length, reason: "same_surname" });
  }
  for (const h of args.otherHolders)
    if (h.cwid !== args.cwid && h.shared >= MIN_SHARED && !cwids.has(h.cwid))
      cwids.set(h.cwid, { shared: h.shared, reason: "same_id" });
  const orcids = new Map<string, number | null>();
  for (const o of args.otherIds)
    if ((o.shared === null || o.shared >= MIN_SHARED) && !orcids.has(o.orcid))
      orcids.set(o.orcid, o.shared);
  const cwidList = [...cwids.keys()].sort();
  const orcidList = [...orcids.keys()].sort();
  return {
    competitor: cwids.size > 0 || orcids.size > 0,
    cwids: cwidList,
    orcids: orcidList,
    detail: {
      cwids: cwidList.map((c) => ({ cwid: c, ...cwids.get(c)! })),
      orcids: orcidList.map((o) => ({ orcid: o, shared: orcids.get(o)! })),
    },
  };
}

export type EvidenceRow = {
  cwid: string;
  orcid: string;
  band: Band;
  instMatch: boolean;
  historyMatch: boolean;
  emailVerified: boolean;
  nameAgrees: boolean;
  shared: number;
  competitor: boolean;
  competitorCwids: string[];
  competitorOrcids: string[];
  worksTotal: number;
  newWorks: number;
  newWorksSample: NewWork[];
  /** The facts behind the chips. `shared` holds bare PMIDs until
   *  `withSharedPaperDetail` fills in title, year and journal. */
  evidenceDetail: OrcidEvidenceDetail;
  recordModifiedAt: Date | null;
  /** The pair is the iD on file (`scoreOnFile`): evidence for the Confirmed view,
   *  never an open candidate. Absent on every candidate row. */
  onFile?: true;
};

type EvidenceScholar = NamedScholar & {
  email: string | null;
  /** The address on the person's linked Cornell Ithaca row (`linkedNetids`). A
   *  verified match on it counts like one on `email`, but is never auto-confirmed. */
  cornellEmail?: string | null;
  /** `scholar.primary_title` / `primary_department`, what the queue card shows.
   *  Absent = not known: no title match. */
  primaryTitle?: string | null;
  primaryDepartment?: string | null;
  division?: { name: string } | null;
  /** Cornell Ithaca: every department Cornell's directory lists for the person
   *  (`loadIthacaDepartments`). Absent = only `primaryDepartment` is known. */
  departments?: readonly string[];
  /** `scholar.campus`: "wcm" or "ithaca". Absent = WCM. */
  campus?: string | null;
};

/** Which optional band terms are switched on. Absent = off. */
export type BandFlags = {
  /** `ORCID_HISTORY_BAND` */
  historyBand?: boolean;
  /** `ORCID_BYLINE_BAND` */
  bylineBand?: boolean;
  /** `ORCID_NAME_ONLY_CAP` */
  nameOnlyCap?: boolean;
  /** `ORCID_RPM_REJECTED_CONTESTS` */
  rpmRejectedContests?: boolean;
  /** `ORCID_TITLE_SIGNAL` */
  titleSignal?: boolean;
  /** `ORCID_WEILL_LINE_BAND` */
  weillLineBand?: boolean;
  /** `ORCID_UNIQUE_NAME_BAND` */
  uniqueNameBand?: boolean;
  /** `ORCID_UNIQUE_NAME_OWN_CAMPUS`: the unique-name rule asks for a line on the
   *  scholar's own campus (`campusLine`) instead of a Weill Cornell line. */
  uniqueNameOwnCampus?: boolean;
};

type BandRow = Pick<
  EvidenceRow,
  | "emailVerified"
  | "instMatch"
  | "historyMatch"
  | "shared"
  | "competitor"
  | "nameAgrees"
  | "evidenceDetail"
>;

/** The feedback rules' inputs to `bandOf`, from the facts the row stores and the
 *  flags. The title signal counts only when the names agree, and only to exempt
 *  a pair from the name-only cap. Pure. */
export function feedbackTerms(
  r: Pick<BandRow, "nameAgrees" | "evidenceDetail">,
  flags: BandFlags,
): Required<Pick<BandInput, "nameOnly" | "rpmContested">> {
  const d = r.evidenceDetail;
  const exempt = flags.titleSignal === true && r.nameAgrees && d.titles?.result === "title_dept";
  return {
    nameOnly: flags.nameOnlyCap === true && d.nameOnly === true && !exempt,
    rpmContested: flags.rpmRejectedContests === true && (d.rpmRejected ?? 0) > 0,
  };
}

/** A row's band under the given flags. `bylinePapers` overrides the row's own
 *  count (and the byline flag), for the shift helpers. A pair ReCiter contests
 *  gets no Ithaca-source lift either. Pure. */
export function rowBand(r: BandRow, flags: BandFlags, bylinePapers?: number): Band {
  const terms = feedbackTerms(r, flags);
  const band = bandOf({
    ...r,
    historyMatch: flags.historyBand === true && r.historyMatch,
    byline:
      bylinePapers ??
      (flags.bylineBand === true ? bylineBandPapers(r.evidenceDetail.byline) : 0),
    ...terms,
  });
  const lifted = terms.rpmContested
    ? band
    : affiliationManagerBand(
        band,
        { ...r, netidFits: r.evidenceDetail.netidFits },
        r.evidenceDetail.sources,
      );
  if (lifted === "email_verified") return lifted;
  return (flags.weillLineBand === true && isWeillLineStrong(r)) ||
    (flags.uniqueNameBand === true && isUniqueNameStrong(r, flags.uniqueNameOwnCampus === true)) ||
    isTwoKindsStrong(r) ||
    isDegreeStrong(r)
    ? "strong"
    : lifted;
}

/** One of our degrees from outside Cornell is on the record, with its school, level and
 *  year (`degreeDetailOf`), and no doctorate conflicts; the names agree, nobody competes
 *  and ReCiter rejected none of the iD's papers. Strong whatever the name-only cap says. Pure. */
export function isDegreeStrong(
  r: Pick<BandRow, "nameAgrees" | "competitor" | "evidenceDetail">,
): boolean {
  const { degrees, rpmRejected } = r.evidenceDetail;
  return (
    !!degrees?.match &&
    !degrees.conflict &&
    r.nameAgrees &&
    !r.competitor &&
    (rpmRejected ?? 0) === 0
  );
}

/** How many kinds of evidence, beyond the name, tie the record to the scholar:
 *  a Cornell or WCM affiliation or email; our department or division on such an entry;
 *  another institution from the scholar's own history (Identity repeats Cornell there,
 *  which is the first kind, not a second); and publications (a shared paper, or an
 *  uncontested accepted byline that prints the iD). Pure. */
export function evidenceKinds(
  r: Pick<BandRow, "instMatch" | "shared" | "evidenceDetail">,
): number {
  const d = r.evidenceDetail;
  return [
    r.instMatch,
    d.unitMatch !== undefined,
    (d.institutions ?? []).some((p) => p.ours.source !== "wcm" && !/cornell/i.test(p.orcid.name)),
    r.shared >= 1 || bylineBandPapers(d.byline) >= 1,
  ].filter(Boolean).length;
}

/** Two or more kinds of evidence (`evidenceKinds`), the names agree, nobody competes
 *  and ReCiter rejected none of the iD's papers. Strong whatever the name-only cap
 *  says. On prod's pairs rated below Strong, 2026-12-22: 255 confirmed, 1 whose
 *  scholar has another iD, 599 open. Pure. */
export function isTwoKindsStrong(
  r: Pick<BandRow, "nameAgrees" | "competitor" | "instMatch" | "shared" | "evidenceDetail">,
): boolean {
  return (
    r.nameAgrees &&
    !r.competitor &&
    (r.evidenceDetail.rpmRejected ?? 0) === 0 &&
    evidenceKinds(r) >= 2
  );
}

/** The record lists a Weill Cornell line and no other ORCID record carries the
 *  scholar's first and last name (`nameCount` 1, `scholarAskName`); the names agree, nobody competes,
 *  and ReCiter rejected none of the iD's papers. Needs no dates and no shared
 *  paper. Strong whatever the name-only cap says. On prod's decided pairs,
 *  2026-12-21: 87 right, 0 wrong, 117 open. With `ownCampus`, the line must be on
 *  the scholar's own campus (`campusLine`): a Weill Cornell line for a WCM scholar,
 *  a plain Cornell one for an Ithaca scholar. Pure. */
export function isUniqueNameStrong(
  r: Pick<BandRow, "nameAgrees" | "competitor" | "evidenceDetail">,
  ownCampus = false,
): boolean {
  const d = r.evidenceDetail;
  return (
    (ownCampus ? d.campusLine === true : d.weillLine !== undefined) &&
    d.nameCount === 1 &&
    r.nameAgrees &&
    !r.competitor &&
    (d.rpmRejected ?? 0) === 0
  );
}

/** The name to count on ORCID for a pair: the scholar's own first and last name
 *  (first and last word of preferredName, else fullName), and only when the record's
 *  given and family names carry them. Counting the record's own spelling let a
 *  record with a middle name ("David Jinsoo Lee") pass as unique for any David Lee
 *  (prod, 2026-12-22: 12 Ithaca scholars with two Strong iDs). Null = no count, no
 *  lift: an initial for a first name, a nickname the record does not carry. Pure. */
export function scholarAskName(
  scholar: { fullName: string; preferredName: string } | undefined,
  record: { given: string | null; family: string | null },
): { given: string; family: string } | null {
  const words = (v: string | null | undefined) =>
    fold(v ?? "").toLowerCase().split(/[^a-z0-9-]+/).filter(Boolean);
  const mine = words(scholar?.preferredName).length >= 2 ? words(scholar?.preferredName) : words(scholar?.fullName);
  const given = mine[0];
  const family = mine.at(-1);
  if (mine.length < 2 || !given || !family || given.replace(/-/g, "").length < 2) return null;
  return words(record.given).includes(given) && words(record.family).includes(family)
    ? { given, family }
    : null;
}

/** The pairs worth a name count: everything `isUniqueNameStrong` asks but the count
 *  (under either line test, so the run can log the own-campus moves with its flag
 *  off), a given and a family name to ask with, and a band the rule could raise. Pure. */
export function wantsNameCount(r: Pick<EvidenceRow, keyof BandRow | "band">): boolean {
  const n = r.evidenceDetail.names.orcid;
  return (
    r.band !== "strong" &&
    r.band !== "email_verified" &&
    !!n.given?.trim() &&
    !!n.family?.trim() &&
    [false, true].some((own) =>
      isUniqueNameStrong({ ...r, evidenceDetail: { ...r.evidenceDetail, nameCount: 1 } }, own),
    )
  );
}

/** The record lists a Weill Cornell line (not plain "Cornell") whose start or end
 *  is within a year of one of the scholar's appointments, or the pair shares a
 *  paper; the names agree, nobody competes, and ReCiter rejected none of the iD's
 *  papers. The former-people rule (`bandPeople`), for scholars. Strong whatever
 *  the name-only cap says. On prod's decided pairs, 2026-12-21: 251 right, 2 wrong. Pure. */
export function isWeillLineStrong(
  r: Pick<BandRow, "nameAgrees" | "competitor" | "shared" | "evidenceDetail">,
): boolean {
  const d = r.evidenceDetail;
  return (
    d.weillLine !== undefined &&
    (d.weillLine.dates || r.shared >= 1) &&
    r.nameAgrees &&
    !r.competitor &&
    (d.rpmRejected ?? 0) === 0
  );
}

/** The record lists a line on the scholar's own campus. WCM: a Weill Cornell line.
 *  Ithaca: a Cornell line that is not Weill Cornell (Cornell University, Cornell
 *  Tech, the Johnson school), or a public @cornell.edu email. A Cornell Ithaca
 *  person is rarely listed under Weill Cornell, and a WCM person only now and then
 *  under plain Cornell, so the other campus's line does not count. Pure. */
export function campusLineOf(
  inst: { pairs: readonly OrcidInstitutionPair[]; email: string | null },
  campus: string | null | undefined,
): boolean {
  const weill = (p: OrcidInstitutionPair) => isWeillCornellOrg(p.orcid.name, p.ours.name);
  return campus === "ithaca"
    ? inst.pairs.some((p) => !weill(p)) || /@cornell\.edu$/i.test(inst.email ?? "")
    : inst.pairs.some(weill);
}

/** A scholar's appointment years; `end` null = current. */
export type AppointmentYears = { start: number | null; end: number | null };

/** The record's Weill Cornell lines against the scholar's appointments: undefined
 *  when it lists none, else whether a line's start or end year is within one of an
 *  appointment's (a current appointment ends `thisYear`). Pure. */
export function weillLineOf(
  pairs: readonly OrcidInstitutionPair[],
  stints: readonly AppointmentYears[],
  thisYear: number,
): { dates: boolean } | undefined {
  const weill = pairs.filter((p) => isWeillCornellOrg(p.orcid.name, p.ours.name));
  if (weill.length === 0) return undefined;
  const near = (a: number | null, b: number | null) =>
    a !== null && b !== null && Math.abs(a - b) <= 1;
  return {
    dates: weill.some((p) =>
      stints.some((s) => near(p.orcid.start, s.start) || near(p.orcid.end, s.end ?? thisYear)),
    ),
  };
}

/** Every evidence row for a population, from the fetched facts and the scholars'
 *  work indexes. `pairs` is every non-dismissed (cwid, orcid) of an active scholar
 *  (on-file ones included: they still compete); `onFile` the pairs left out of
 *  the output, or with `scoreOnFile` scored like any other and flagged `onFile`.
 *  A pair whose record could not be fetched gets no row, and makes
 *  the scholar's other pairs competitors (rule 2 cannot be ruled out). Rule 3
 *  needs no such guard: every holder of an iD is scored from the same record.
 *  Pure. */
export function assembleEvidence(args: {
  pairs: Array<{ cwid: string; orcid: string }>;
  onFile: Set<string>;
  facts: Map<string, RecordFacts>;
  scholars: Map<string, EvidenceScholar>;
  works: ScholarWorkIndex;
  /** Active scholars, for the same-surname rule. */
  active: EvidenceScholar[];
  /** v2: cwid → the scholar's own institution history (education, external
   *  appointments, ReCiter Identity). Absent = none known. */
  history?: Map<string, HistoryInstitution[]>;
  /** LOWERCASE cwid → the scholar's degrees. Absent = none known. */
  degrees?: ReadonlyMap<string, readonly OwnDegree[]>;
  /** v2: `cwid|orcid` → its `orcid_candidate` sources. */
  sources?: Map<string, string[]>;
  /** v2: let `history_match` count toward the band (`ORCID_HISTORY_BAND`).
   *  Absent = false: history_match is persisted but the band is inst_match's. */
  historyBand?: boolean;
  /** v2.1: cwid → the scholar's publications' titles and years, for the title
   *  match of works with no id. Absent = no title match. */
  titles?: Map<string, ScholarTitle[]>;
  /** v2.1: LOWERCASE cwid → PMID → ReCiter assertion, for the records' PMIDs.
   *  Absent = ReCiter was not read: no accepted lift, statuses unknown. */
  reciter?: Map<string, Map<string, ReciterAssertion>>;
  /** The byline iDs reciterdb holds. Absent = not read: no byline evidence. */
  bylines?: BylineIndex;
  /** The PubMed and Crossref rows in one index. Absent = Crossref not read: PubMed
   *  alone. Ignored without `bylines`. */
  bylinesWithCrossref?: BylineIndex;
  /** iD → the scholars who have it on file: a rival claim to the byline papers. */
  heldBy?: ReadonlyMap<string, readonly string[]>;
  /** Let byline papers count toward the band (`ORCID_BYLINE_BAND`). Absent =
   *  false: they are listed but the band ignores them. */
  bylineBand?: boolean;
  /** Let Crossref's rows count and contest like PubMed's (`ORCID_BYLINE_CROSSREF`).
   *  Absent = false: its papers are listed, the rest is PubMed's alone. */
  bylineCrossref?: boolean;
  /** `cwid|orcid` → the pair's `rpm_inferred` candidate row's `articles_rejected`
   *  (pairs with none may be left out). Absent = not read: 0 everywhere. */
  rpmRejected?: ReadonlyMap<string, number>;
  /** The three feedback rules (`ORCID_NAME_ONLY_CAP`, `ORCID_RPM_REJECTED_CONTESTS`,
   *  `ORCID_TITLE_SIGNAL`). Absent = false: the facts are stored, the band ignores them. */
  nameOnlyCap?: boolean;
  rpmRejectedContests?: boolean;
  titleSignal?: boolean;
  /** `ORCID_WEILL_LINE_BAND`. Absent = false: `weillLine` is stored, the band ignores it. */
  weillLineBand?: boolean;
  /** `ORCID_UNIQUE_NAME_BAND`. No effect here: `nameCount` is looked up after assembly. */
  uniqueNameBand?: boolean;
  /** cwid → the scholar's appointment years, for `weillLine`. Absent = none known. */
  stints?: ReadonlyMap<string, readonly AppointmentYears[]>;
  /** The year a current appointment is taken to end in. Absent = this year. */
  thisYear?: number;
  /** `ORCID_EVIDENCE_ON_FILE`: also score the `onFile` pairs, with the same facts
   *  and band as a candidate, each flagged `onFile`. Absent = false: no row. */
  scoreOnFile?: boolean;
  /** With `scoreOnFile`: the `onFile` pairs no `orcid_candidate` row names, added to
   *  `pairs` only to be scored. They are scored against the scholar's candidates and
   *  the iD's other claimants, but are not a rival to anyone else's pair, so every
   *  candidate row comes out as it would without them. */
  onFileOnly?: ReadonlySet<string>;
}): EvidenceRow[] {
  const key = (cwid: string, orcid: string) => `${cwid}|${orcid}`;
  // A coauthor's iD gets no row and is no rule-2 competitor. On-file iDs stay, and
  // so do Affiliation Manager pairs: Cornell's library asserted them, so a name
  // mismatch is for a human to look at, not a reason to hide the pair.
  const pairs = args.pairs.filter((p) => {
    const f = args.facts.get(p.orcid);
    const s = args.scholars.get(p.cwid);
    return (
      args.onFile.has(key(p.cwid, p.orcid)) ||
      isAffiliationManagerPair(args.sources?.get(key(p.cwid, p.orcid))) ||
      !f ||
      !s ||
      !nameDisagrees(f, s)
    );
  });
  const reciter = args.reciter ? withReciterAccepted(args.works, args.reciter) : null;
  const works = reciter?.works ?? args.works;
  // The record as this scholar sees it: works with no id matched to the
  // scholar's own paper by title get that PMID (v2.1 item 3).
  const pairFacts = new Map<string, Pick<RecordFacts, "works" | "workIds">>();
  const factsFor = (cwid: string, orcid: string) => {
    const k = key(cwid, orcid);
    const hit = pairFacts.get(k);
    if (hit) return hit;
    const f = args.facts.get(orcid);
    if (!f) return undefined;
    const pubs = args.titles?.get(cwid);
    let out: Pick<RecordFacts, "works" | "workIds"> = f;
    if (pubs) {
      const ws = f.works.map((w) => {
        const pmid = matchByTitle(w, pubs);
        return pmid
          ? { ...w, pmid, ids: new Set([`pmid:${pmid}`]), resolvedBy: "title" as const }
          : w;
      });
      if (ws.some((w, i) => w !== f.works[i])) {
        const ids = new Set(f.workIds);
        for (const w of ws) for (const id of w.ids) ids.add(id);
        out = { works: ws, workIds: ids };
      }
    }
    pairFacts.set(k, out);
    return out;
  };
  const shared = new Map<string, number>();
  for (const p of pairs) {
    const f = factsFor(p.cwid, p.orcid);
    if (f) shared.set(key(p.cwid, p.orcid), sharedPapers(f.workIds, works.get(p.cwid)).size);
  }
  const byCwid = new Map<string, string[]>();
  const byOrcid = new Map<string, string[]>();
  for (const p of pairs) {
    if (args.onFileOnly?.has(key(p.cwid, p.orcid))) continue;
    byCwid.set(p.cwid, [...(byCwid.get(p.cwid) ?? []), p.orcid]);
    byOrcid.set(p.orcid, [...(byOrcid.get(p.orcid) ?? []), p.cwid]);
  }
  const index = buildNameIndex(args.active);

  const rows: EvidenceRow[] = [];
  for (const p of pairs) {
    const isOnFile = args.onFile.has(key(p.cwid, p.orcid));
    if (isOnFile && args.scoreOnFile !== true) continue;
    const record = args.facts.get(p.orcid);
    const s = args.scholars.get(p.cwid);
    if (!record || !s) continue;
    const f = { ...record, ...factsFor(p.cwid, p.orcid)! };
    const mine = works.get(p.cwid);
    const sameSurname = new Map<string, EvidenceScholar>();
    for (const k of new Set([lastNameKey(fold(s.fullName)), lastNameKey(fold(s.preferredName))])) {
      for (const o of index.get(k) ?? []) sameSurname.set(o.cwid, o as EvidenceScholar);
    }
    const comp = findCompetitors({
      cwid: p.cwid,
      workIds: f.workIds,
      mine,
      sameSurname: [...sameSurname.values()].map((o) => ({
        cwid: o.cwid,
        works: works.get(o.cwid),
      })),
      otherIds: (byCwid.get(p.cwid) ?? [])
        .filter((o) => o !== p.orcid)
        // No facts = the fetch failed: unknown, which rule 2 reads as a competitor.
        .map((o) => ({
          orcid: o,
          shared: args.facts.has(o) ? (shared.get(key(p.cwid, o)) ?? 0) : null,
        })),
      otherHolders: (byOrcid.get(p.orcid) ?? [])
        .filter((c) => c !== p.cwid)
        .map((c) => ({ cwid: c, shared: shared.get(key(c, p.orcid)) ?? 0 })),
    });
    const email = verifiedEmailOf(f, s.email) ?? verifiedEmailOf(f, s.cornellEmail ?? null);
    const inst = instMatchFacts(f);
    const history = historyMatches(f.orgs, args.history?.get(p.cwid.toLowerCase()) ?? []);
    const rule = surnameRule(recordFamilyName(f), s);
    const givenAgrees = givenNamesAgree(f.names, s);
    const e = {
      emailVerified: email !== null,
      instMatch: inst.pairs.length > 0 || inst.email !== null,
      historyMatch: history.length > 0,
      shared: shared.get(key(p.cwid, p.orcid)) ?? 0,
      competitor: comp.competitor,
      nameAgrees: givenAgrees && rule !== null,
    };
    const assertions = args.reciter
      ? (args.reciter.get(p.cwid.toLowerCase()) ?? new Map<string, ReciterAssertion>())
      : null;
    const nw = newWorksOf(f, mine, assertions);
    const recordPmids = new Set(f.works.map((w) => w.pmid).filter((x): x is string => !!x));
    const acceptedInReciter = [...(reciter?.added.get(p.cwid.toLowerCase()) ?? [])].filter((x) =>
      recordPmids.has(x),
    ).length;
    const sharedPmids = [...sharedPapers(f.workIds, mine)].sort((a, b) => Number(b) - Number(a));
    const factsIn = (index: BylineIndex) =>
      bylineFactsOf(index, p.cwid, p.orcid, args.heldBy?.get(p.orcid));
    const pubmed = args.bylines ? factsIn(args.bylines) : null;
    // Every paper listed, whoever prints the iD; `bf` is what the band reads.
    const listed =
      pubmed && args.bylinesWithCrossref ? factsIn(args.bylinesWithCrossref) : pubmed;
    const bf = args.bylineCrossref === true ? listed : pubmed;
    const counted = new Set(bf?.papers.map((x) => x.pmid));
    const uncounted = (listed?.papers ?? []).filter((x) => !counted.has(x.pmid)).length;
    const uncountedContests = listed && bf && contestsBeyond(listed, bf);
    const byline: OrcidBylineDetail | null = bf && {
      ...bf,
      total: bf.papers.length,
      ...(uncounted > 0 ? { uncounted } : {}),
      ...(uncountedContests ? { uncountedContests } : {}),
      papers: (listed ?? bf).papers
        .slice(0, SHARED_DETAIL_CAP)
        .map((x) => ({ ...barePaper(x.pmid), sources: x.sources })),
    };
    const sources = [...(args.sources?.get(key(p.cwid, p.orcid)) ?? [])].sort();
    // The title signal reads Cornell employment entries only (the inst_match test).
    const cornellJobs = f.orgs.filter(
      (o) => o.kind === "employment" && instMatchFacts({ emails: [], orgs: [o] }).pairs.length > 0,
    );
    // Cornell Ithaca: education entries too (its students), and the tolerant comparison.
    const ithacaUnit =
      s.campus === "ithaca"
        ? ithacaUnitMatchOf(
            f.orgs.filter((o) =>
              instMatchFacts({ emails: [], orgs: [o] }).pairs.some(
                (x) => !isWeillCornellOrg(x.orcid.name, x.ours.name),
              ),
            ),
            [s.primaryDepartment, ...(s.departments ?? [])],
          )
        : null;
    const unitMatch =
      ithacaUnit?.ours ?? unitMatchOf(cornellJobs, [s.primaryDepartment, s.division?.name]);
    const titles = titleDetailOf(
      cornellJobs,
      { title: s.primaryTitle ?? null, department: s.primaryDepartment ?? null },
    );
    const ourDegrees = args.degrees?.get(p.cwid.toLowerCase()) ?? [];
    const degrees = degreeDetailOf(f.orgs, ourDegrees);
    const earlyWorks = earlyWorksOf(f.works, ourDegrees);
    const weillLine = weillLineOf(
      inst.pairs,
      args.stints?.get(p.cwid) ?? [],
      args.thisYear ?? new Date().getUTCFullYear(),
    );
    const evidenceDetail: OrcidEvidenceDetail = {
      names: {
        orcid: {
          credit: f.credit ?? null,
          given: f.given,
          family: f.family,
          other: f.otherNames ?? [],
        },
        givenAgrees,
        surnameRule: rule,
      },
      institutions: [...inst.pairs, ...history],
      affiliations: recordAffiliations(f.orgs),
      ...(degrees ? { degrees } : {}),
      ...(earlyWorks ? { earlyWorks } : {}),
      institutionEmail: inst.email,
      email,
      shared: sharedPmids.slice(0, SHARED_DETAIL_CAP).map(barePaper),
      ...(byline ? { byline } : {}),
      competitors: comp.detail,
      sources,
      worksDropped: f.worksDropped ?? 0,
      workStatus: {
        counts: nw.counts,
        unknown: nw.unknown,
        reciterRead: args.reciter !== undefined,
        acceptedInReciter,
        resolvedByDoi: f.works.filter((w) => w.resolvedBy === "doi").length,
        resolvedByTitle: f.works.filter((w) => w.resolvedBy === "title").length,
        pubmedUnknown: f.works.filter((w) => w.pubmedUnknown).length,
      },
      nameOnly: isNameOnly(sources),
      rpmRejected: args.rpmRejected?.get(key(p.cwid, p.orcid)) ?? 0,
      ...(titles ? { titles } : {}),
      ...(unitMatch ? { unitMatch } : {}),
      ...(ithacaUnit
        ? {
            unitEntry: {
              kind: ithacaUnit.entry.kind,
              department: ithacaUnit.entry.department!.trim(),
            },
          }
        : {}),
      ...(weillLine ? { weillLine } : {}),
      ...(campusLineOf(inst, s.campus) ? { campusLine: true as const } : {}),
      ...(s.campus === "ithaca" && !givenAgrees && rule !== null && netidFitsRecord(p.cwid, f)
        ? { netidFits: true as const }
        : {}),
    };
    rows.push({
      cwid: p.cwid,
      orcid: p.orcid,
      band: rowBand({ ...e, evidenceDetail }, args),
      ...e,
      competitorCwids: comp.cwids,
      competitorOrcids: comp.orcids,
      worksTotal: nw.total,
      newWorks: nw.count,
      newWorksSample: nw.sample,
      evidenceDetail,
      recordModifiedAt: f.modifiedAt,
      ...(isOnFile ? { onFile: true as const } : {}),
    });
  }
  // One iD, two open Cornell Ithaca people whose department it names: the department
  // cannot tell them apart, so it counts for neither.
  const unitRows = Map.groupBy(
    rows.filter((r) => !r.onFile && r.evidenceDetail.unitEntry),
    (r) => r.orcid,
  );
  for (const same of unitRows.values()) {
    if (same.length < 2) continue;
    for (const r of same) {
      delete r.evidenceDetail.unitMatch;
      delete r.evidenceDetail.unitEntry;
      r.band = rowBand(r, args);
    }
  }
  return rows;
}

/** `ORCID_EVIDENCE_ON_FILE`: exactly "on" also scores each scholar's iD on file. */
export function isEvidenceOnFileEnabled(): boolean {
  return process.env.ORCID_EVIDENCE_ON_FILE === "on";
}

/** The (cwid, iD on file) pairs of the scored population that no candidate row
 *  names: the ones `ORCID_EVIDENCE_ON_FILE` adds to the run. A dismissed pair is
 *  left out (the iD should not be on file at all). Pure. */
export function onFileOnlyPairs(
  scholars: Iterable<{ cwid: string; orcid: string | null }>,
  candidates: ReadonlySet<string>,
  dismissed: ReadonlySet<string>,
): Array<{ cwid: string; orcid: string }> {
  const out: Array<{ cwid: string; orcid: string }> = [];
  for (const s of scholars) {
    if (!s.orcid) continue;
    const k = `${s.cwid}|${s.orcid}`;
    if (candidates.has(k) || dismissed.has(k)) continue;
    out.push({ cwid: s.cwid, orcid: s.orcid });
  }
  return out;
}

/** The facts a recheck reads, as one string: the band, and what the Confirmed
 *  view's reasons are computed from. Two runs with the same signature give a
 *  reviewer nothing new to look at. Pure. */
export function recheckSignature(r: {
  band: string;
  competitor: boolean;
  nameAgrees: boolean;
  evidenceDetail: unknown;
}): string {
  const d = (r.evidenceDetail ?? {}) as {
    nameOnly?: unknown;
    sources?: unknown;
    rpmRejected?: unknown;
    byline?: { rejected?: unknown; otherHolders?: unknown; otherIds?: unknown } | null;
  };
  const some = (v: unknown) => Array.isArray(v) && v.length > 0;
  return JSON.stringify([
    r.band,
    r.competitor,
    r.nameAgrees,
    d.nameOnly === true,
    some(d.sources),
    Number(d.rpmRejected ?? 0) > 0,
    Number(d.byline?.rejected ?? 0) > 0 || some(d.byline?.otherHolders) || some(d.byline?.otherIds),
  ]);
}

/** `cwid|orcid` → the row's `changed_at`: the previous run's when that run wrote
 *  one and the signature is the same, else `now`. Pure. */
export function changedAtFor(
  rows: readonly EvidenceRow[],
  previous: ReadonlyArray<{
    cwid: string;
    orcid: string;
    band: string;
    competitor: boolean;
    nameAgrees: boolean;
    evidenceDetail: unknown;
    changedAt: Date | null;
  }>,
  now: Date,
): Map<string, Date> {
  const before = new Map(previous.map((p) => [`${p.cwid}|${p.orcid}`, p]));
  return new Map(
    rows.map((r) => {
      const k = `${r.cwid}|${r.orcid}`;
      const p = before.get(k);
      const same = !!p?.changedAt && recheckSignature(p) === recheckSignature(r);
      return [k, same ? p.changedAt! : now];
    }),
  );
}

const barePaper = (pmid: string): OrcidSharedPaper => ({
  pmid,
  doi: null,
  title: null,
  year: null,
  journal: null,
});

/** Fills each row's shared and byline papers with title, year, journal and DOI from
 *  our publications (`papers`: pmid → its row). A PMID with no row keeps its id. Pure. */
export function withSharedPaperDetail(
  rows: EvidenceRow[],
  papers: Map<string, Omit<OrcidSharedPaper, "pmid">>,
): EvidenceRow[] {
  const fill = <T extends OrcidSharedPaper>(xs: T[]) =>
    xs.map((p) => ({ ...p, ...(papers.get(p.pmid) ?? {}) }));
  return rows.map(({ evidenceDetail: d, ...r }) => ({
    ...r,
    evidenceDetail: {
      ...d,
      shared: fill(d.shared),
      ...(d.byline ? { byline: { ...d.byline, papers: fill(d.byline.papers) } } : {}),
    },
  }));
}

/** The scholars' own institution history from our tables plus ReCiter Identity,
 *  keyed by LOWERCASE cwid (Identity's uid is lowercase). Pure. */
export function buildHistory(args: {
  education: Array<{ cwid: string; institution: string }>;
  appointments: Array<{ cwid: string; organization: string }>;
  identity: Map<string, string[]>;
}): Map<string, HistoryInstitution[]> {
  const out = new Map<string, HistoryInstitution[]>();
  const add = (cwid: string, h: HistoryInstitution) => {
    const k = cwid.toLowerCase();
    const xs = out.get(k) ?? [];
    if (!xs.some((x) => x.name === h.name && x.source === h.source)) xs.push(h);
    out.set(k, xs);
  };
  for (const e of args.education)
    if (e.institution?.trim()) add(e.cwid, { name: e.institution.trim(), source: "education" });
  for (const a of args.appointments)
    if (a.organization?.trim()) add(a.cwid, { name: a.organization.trim(), source: "appointment" });
  for (const [cwid, names] of args.identity)
    for (const n of names) add(cwid, { name: n, source: "identity" });
  return out;
}

/** Replace each pair whose iD ORCID reports as deprecated with the same scholar
 *  paired to the primary iD, unless that pair is dismissed or already present. A
 *  deprecated iD with no named primary is dropped. The deprecated iD itself never
 *  reaches the evidence table: confirming it would put a dead iD on file. A moved
 *  pair's `sources` (`cwid|orcid` → sources) are added under the primary iD, so the
 *  rules that read them still know who named the pair. Otherwise pure. */
export function substituteDeprecated(
  pairs: ReadonlyArray<{ cwid: string; orcid: string }>,
  deprecated: ReadonlyMap<string, string | null>,
  dismissed: ReadonlySet<string>,
  sources?: Map<string, string[]>,
): { pairs: Array<{ cwid: string; orcid: string }>; replaced: number; dropped: number } {
  const out: Array<{ cwid: string; orcid: string }> = [];
  const have = new Set<string>();
  let replaced = 0;
  let dropped = 0;
  const push = (cwid: string, orcid: string) => {
    const k = `${cwid}|${orcid}`;
    if (have.has(k)) return;
    have.add(k);
    out.push({ cwid, orcid });
  };
  for (const p of pairs) if (!deprecated.has(p.orcid)) push(p.cwid, p.orcid);
  for (const p of pairs) {
    if (!deprecated.has(p.orcid)) continue;
    const primary = deprecated.get(p.orcid) ?? null;
    if (!primary || deprecated.has(primary) || dismissed.has(`${p.cwid}|${primary}`)) {
      dropped++;
      continue;
    }
    replaced++;
    push(p.cwid, primary);
    const moved = sources?.get(`${p.cwid}|${p.orcid}`);
    if (sources && moved)
      sources.set(`${p.cwid}|${primary}`, [
        ...new Set([...(sources.get(`${p.cwid}|${primary}`) ?? []), ...moved]),
      ]);
  }
  return { pairs: out, replaced, dropped };
}

const isAffiliationManagerPair = (sources: readonly string[] | undefined) =>
  !!sources?.includes("cornell_affiliation_manager");

/** Ithaca sources that make a pair a strong suggestion: the Affiliation Manager map,
 *  and a web-page inference (papers on the person's own Cornell page). Only the
 *  first also keeps a name-mismatched pair and qualifies for bulk confirm. */
const ITHACA_STRONG_SOURCES = ["cornell_affiliation_manager", "web_page_seed"];

/**
 * Ithaca ORCID plan, step 2: a Cornell Affiliation Manager pair (the library's
 * NetID→ORCID map), or a web-page inference (step 5), is a strong suggestion when
 * no other scholar claims the iD and the record's name agrees. For an Affiliation
 * Manager pair the name also counts as agreeing when only the given name differs and
 * the NetID fits the record's (`netidFits`): nicknames and chosen English names. On
 * prod 2026-12-22, 95 of the 104 open pairs whose names differed. Ithaca rows have no SPS publications, so the shared-paper
 * rule could never get them there. Never above `email_verified`. Pure.
 */
export function affiliationManagerBand(
  band: Band,
  e: { competitor: boolean; nameAgrees: boolean; netidFits?: boolean },
  sources: readonly string[] | undefined,
): Band {
  const named = e.nameAgrees || (e.netidFits === true && isAffiliationManagerPair(sources));
  if (!ITHACA_STRONG_SOURCES.some((x) => sources?.includes(x)) || e.competitor || !named)
    return band;
  return band === "email_verified" || band === "strong" ? band : "strong";
}

/** The verified address is the scholar's own, not their linked Cornell row's. Pure. */
export function ownEmailVerified(
  r: { evidenceDetail: Pick<OrcidEvidenceDetail, "email"> },
  s: Pick<EvidenceScholar, "email"> | undefined,
): boolean {
  return !!r.evidenceDetail.email && r.evidenceDetail.email === s?.email?.trim().toLowerCase();
}

/** The `email_verified` rows the auto-confirm may write: the scholar has no iD
 *  on file (`held`: `scholar.orcid`), the pair
 *  is not dismissed, the scholar has exactly one such row, and no other scholar
 *  holds or is email-verified for the iD. The last two are stricter than the
 *  spec on purpose (see its Deviations). Pure. */
export function planAutoConfirm(
  rows: Array<Pick<EvidenceRow, "cwid" | "orcid" | "band">>,
  held: Map<string, string | null>,
  dismissed: Set<string>,
  /** The scholars the ETL may confirm for: active WCM rows. Cornell Ithaca iDs are
   *  human-confirmed only (Ithaca ORCID plan, decision 3). */
  eligible: ReadonlySet<string>,
  /** `cwid|orcid` → its `orcid_candidate` sources. A pair only the authorship_byline
   *  source names is for a librarian to check, never for the ETL to confirm. */
  sources?: ReadonlyMap<string, readonly string[]>,
): Array<{ cwid: string; orcid: string }> {
  const verified = rows.filter((r) => r.band === "email_verified");
  const perCwid = new Map<string, number>();
  const perOrcid = new Map<string, number>();
  for (const r of verified) {
    perCwid.set(r.cwid, (perCwid.get(r.cwid) ?? 0) + 1);
    perOrcid.set(r.orcid, (perOrcid.get(r.orcid) ?? 0) + 1);
  }
  const heldIds = new Set([...held.values()].filter((v): v is string => !!v));
  return verified
    .filter(
      (r) =>
        !held.get(r.cwid) &&
        !dismissed.has(`${r.cwid}|${r.orcid}`) &&
        perCwid.get(r.cwid) === 1 &&
        perOrcid.get(r.orcid) === 1 &&
        !heldIds.has(r.orcid) &&
        eligible.has(r.cwid) &&
        !isAuthorshipBylineOnly(sources?.get(`${r.cwid}|${r.orcid}`) ?? []),
    )
    .map((r) => ({ cwid: r.cwid, orcid: r.orcid }));
}

/** `ORCID_HISTORY_BAND`: exactly "on" lets history_match count toward the band. */
export function isHistoryBandEnabled(): boolean {
  return process.env.ORCID_HISTORY_BAND === "on";
}

/** Rows whose band the history term would change, by band after → count.
 *  For the before/after comparison the spec asks for ahead of the switch. Pure. */
export function historyBandShift(
  rows: readonly EvidenceRow[],
  bylineBand = false,
  flags: BandFlags = {},
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) {
    const byline = bylineBand ? bylineBandPapers(r.evidenceDetail.byline) : 0;
    const terms = feedbackTerms(r, flags);
    const off = bandOf({ ...r, historyMatch: false, byline, ...terms });
    const on = bandOf({ ...r, historyMatch: r.historyMatch, byline, ...terms });
    if (off !== on) out[`${off}->${on}`] = (out[`${off}->${on}`] ?? 0) + 1;
  }
  return out;
}

/** `ORCID_BYLINE_BAND`: exactly "on" lets byline papers count toward the band. */
export function isBylineBandEnabled(): boolean {
  return process.env.ORCID_BYLINE_BAND === "on";
}

/** `ORCID_BYLINE_CROSSREF`: exactly "on" lets Crossref's byline rows count too. */
export function isBylineCrossrefEnabled(): boolean {
  return process.env.ORCID_BYLINE_CROSSREF === "on";
}

/** `ORCID_NAME_ONLY_CAP`: exactly "on" caps a name-search-only pair at Weak. */
export function isNameOnlyCapEnabled(): boolean {
  return process.env.ORCID_NAME_ONLY_CAP === "on";
}

/** `ORCID_RPM_REJECTED_CONTESTS`: exactly "on" lets a ReCiter-rejected paper
 *  contest the iD. */
export function isRpmRejectedContestsEnabled(): boolean {
  return process.env.ORCID_RPM_REJECTED_CONTESTS === "on";
}

/** `ORCID_TITLE_SIGNAL`: exactly "on" lets a title-and-department match exempt a
 *  pair from the name-only cap. */
export function isTitleSignalEnabled(): boolean {
  return process.env.ORCID_TITLE_SIGNAL === "on";
}

/** `ORCID_WEILL_LINE_BAND`: exactly "on" rates a clean pair with a Weill Cornell
 *  line and our dates or a shared paper Strong. */
export function isWeillLineBandEnabled(): boolean {
  return process.env.ORCID_WEILL_LINE_BAND === "on";
}

const bandMoves = (rows: readonly EvidenceRow[], off: BandFlags, on: BandFlags) => {
  const out: Record<string, number> = {};
  for (const r of rows) {
    const a = rowBand(r, off);
    const b = rowBand(r, on);
    if (a !== b) out[`${a}->${b}`] = (out[`${a}->${b}`] ?? 0) + 1;
  }
  return out;
};

/** Rows whose band the name-only cap would change, by band after → count, whatever
 *  its flag; `flags` is every other term as the run has it. Pure. */
export function nameOnlyCapShift(
  rows: readonly EvidenceRow[],
  flags: BandFlags = {},
): Record<string, number> {
  return bandMoves(rows, { ...flags, nameOnlyCap: false }, { ...flags, nameOnlyCap: true });
}

/** Rows whose band a ReCiter-rejected paper would change, as `nameOnlyCapShift`. Pure. */
export function rpmRejectedShift(
  rows: readonly EvidenceRow[],
  flags: BandFlags = {},
): Record<string, number> {
  return bandMoves(
    rows,
    { ...flags, rpmRejectedContests: false },
    { ...flags, rpmRejectedContests: true },
  );
}

/** Rows whose band the title signal would change. It only ever exempts a pair
 *  from the name-only cap, so both sides are computed WITH the cap on: these are
 *  the pairs the cap would hold at Weak and the title would release. Pure. */
export function titleSignalShift(
  rows: readonly EvidenceRow[],
  flags: BandFlags = {},
): Record<string, number> {
  return bandMoves(
    rows,
    { ...flags, nameOnlyCap: true, titleSignal: false },
    { ...flags, nameOnlyCap: true, titleSignal: true },
  );
}

/** `ORCID_UNIQUE_NAME_BAND`: exactly "on" rates a clean pair with a Weill Cornell
 *  line and a name no other ORCID record carries Strong. */
export function isUniqueNameBandEnabled(): boolean {
  return process.env.ORCID_UNIQUE_NAME_BAND === "on";
}

/** `ORCID_UNIQUE_NAME_OWN_CAMPUS`: exactly "on" makes the unique-name rule ask for
 *  a line on the scholar's own campus. No effect unless that rule is on. */
export function isUniqueNameOwnCampusEnabled(): boolean {
  return process.env.ORCID_UNIQUE_NAME_OWN_CAMPUS === "on";
}

/** Rows whose band the unique-name rule would change, as `nameOnlyCapShift`. Pure. */
export function uniqueNameShift(
  rows: readonly EvidenceRow[],
  flags: BandFlags = {},
): Record<string, number> {
  return bandMoves(rows, { ...flags, uniqueNameBand: false }, { ...flags, uniqueNameBand: true });
}

/** Rows whose band the Weill Cornell line rule would change, as `nameOnlyCapShift`. Pure. */
export function weillLineShift(
  rows: readonly EvidenceRow[],
  flags: BandFlags = {},
): Record<string, number> {
  return bandMoves(rows, { ...flags, weillLineBand: false }, { ...flags, weillLineBand: true });
}

/** The row's band with this many byline papers. Pure. */
const bandWithByline = (
  r: EvidenceRow,
  historyBand: boolean,
  byline: number,
  flags: BandFlags = {},
) => rowBand(r, { ...flags, historyBand }, byline);

/** Rows whose band the byline papers would change, by band after → count, whatever
 *  the flag. For the before/after comparison ahead of the switch. Pure. */
export function bylineBandShift(
  rows: readonly EvidenceRow[],
  historyBand: boolean,
  flags: BandFlags = {},
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) {
    const off = bandWithByline(r, historyBand, 0, flags);
    const on = bandWithByline(
      r,
      historyBand,
      bylineBandPapers(r.evidenceDetail.byline),
      flags,
    );
    if (off !== on) out[`${off}->${on}`] = (out[`${off}->${on}`] ?? 0) + 1;
  }
  return out;
}

/** Rows whose band Crossref's byline rows would change, beyond PubMed's, by band after
 *  → count, whatever the flags: up where they add a paper, down where they contest. Pure. */
export function bylineCrossrefShift(
  rows: readonly EvidenceRow[],
  args: Pick<Parameters<typeof assembleEvidence>[0], "heldBy"> & {
    bylines: BylineIndex;
    bylinesWithCrossref: BylineIndex;
  },
  historyBand: boolean,
  flags: BandFlags = {},
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) {
    const bandIn = (index: BylineIndex) => {
      const f = bylineFactsOf(index, r.cwid, r.orcid, args.heldBy?.get(r.orcid));
      const papers = bylineBandPapers({ ...f, total: f.papers.length });
      return bandWithByline(r, historyBand, papers, flags);
    };
    const off = bandIn(args.bylines);
    const on = bandIn(args.bylinesWithCrossref);
    if (off !== on) out[`${off}->${on}`] = (out[`${off}->${on}`] ?? 0) + 1;
  }
  return out;
}

/** `ORCID_EMAIL_AUTOCONFIRM`: exactly "on" writes. */
export function isEmailAutoconfirmEnabled(): boolean {
  return process.env.ORCID_EMAIL_AUTOCONFIRM === "on";
}

type WriteClient = Pick<typeof db.write, "$transaction">;

/** Writes the planned confirms, one transaction each with its audit row. The
 *  scholar write is `WHERE orcid IS NULL`, and a dismissal found inside the
 *  transaction skips the pair, so a run can never overwrite an iD or confirm a
 *  pair dismissed since it was read. Returns the cwids confirmed. */
export async function applyAutoConfirm(
  client: WriteClient,
  plan: Array<{ cwid: string; orcid: string }>,
  now: Date = new Date(),
): Promise<string[]> {
  const done: string[] = [];
  for (const p of plan) {
    const wrote = await client.$transaction(async (tx) => {
      const dismissal = await tx.orcidDismissal.findUnique({
        where: { cwid_orcid: { cwid: p.cwid, orcid: p.orcid } },
      });
      if (dismissal) return false;
      const { count } = await tx.scholar.updateMany({
        where: { cwid: p.cwid, orcid: null },
        data: {
          orcid: p.orcid,
          orcidConfirmedAt: now,
          orcidConfirmMethod: "email_verified",
          orcidConfirmedBy: ETL_ACTOR,
          orcidRecheckedAt: null,
          orcidRecheckedBy: null,
        },
      });
      if (count !== 1) return false;
      await appendAuditRow(tx, {
        actorCwid: ETL_ACTOR,
        impersonatedCwid: null,
        targetEntityType: "scholar",
        targetEntityId: p.cwid,
        action: "orcid_email_autoconfirm",
        fieldsChanged: ["orcid"],
        beforeValues: { orcid: null },
        afterValues: { orcid: p.orcid, method: "email_verified" },
        ts: now,
        requestId: null,
      });
      return true;
    });
    if (wrote) done.push(p.cwid);
  }
  return done;
}

/** The auto-confirm step as main() runs it: with the flag off (or on a dry
 *  run) it only logs the would-confirm count and cwids and writes nothing. */
export async function autoConfirmStep(
  client: WriteClient,
  plan: Array<{ cwid: string; orcid: string }>,
  opts: { enabled: boolean; dryRun: boolean; now?: Date },
): Promise<string[]> {
  if (opts.dryRun || !opts.enabled) {
    console.log(
      `email auto-confirm ${opts.dryRun ? "(dry run)" : "(ORCID_EMAIL_AUTOCONFIRM off)"}: would confirm ${plan.length}: ${plan.map((p) => p.cwid).join(", ")}`,
    );
    return [];
  }
  const done = await applyAutoConfirm(client, plan, opts.now);
  console.log(`email auto-confirm: ${done.length} of ${plan.length} confirmed: ${done.join(", ")}`);
  return done;
}

const chunk = <T>(xs: T[], n: number): T[][] =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/** A "not in PubMed" answer is asked again after this many days (papers reach
 *  PubMed late); a PMID found is kept. */
const MISS_RECHECK_DAYS = 30;
const DOI_KEEP_BATCH = 1000;

/** Answers kept by earlier runs. Empty when the table cannot be read: the run
 *  then looks every DOI up, as before the table existed. */
async function loadKeptPmids(): Promise<Map<string, string | null>> {
  const since = new Date(Date.now() - MISS_RECHECK_DAYS * 86_400_000);
  try {
    const rows = await db.write.doiPmidLookup.findMany({
      where: { OR: [{ pmid: { not: null } }, { checkedAt: { gte: since } }] },
      select: { doi: true, pmid: true },
    });
    return new Map(rows.map((r) => [r.doi, r.pmid]));
  } catch (err) {
    console.warn(`doi_pmid_lookup not read, every DOI looked up: ${(err as Error).message}`);
    return new Map();
  }
}

/** Keeps this run's answers. A failed write costs only next week's lookups. */
async function keepPmids(fresh: ReadonlyMap<string, string | null>): Promise<void> {
  const rows = [...fresh].filter(([doi]) => doi.length <= 255);
  try {
    for (const part of chunk(rows, DOI_KEEP_BATCH)) {
      const values = Prisma.join(part.map(([doi, pmid]) => Prisma.sql`(${doi}, ${pmid}, NOW(3))`));
      await db.write
        .$executeRaw`INSERT INTO doi_pmid_lookup (doi, pmid, checked_at) VALUES ${values}
        ON DUPLICATE KEY UPDATE pmid = VALUES(pmid), checked_at = VALUES(checked_at)`;
    }
  } catch (err) {
    console.warn(`doi_pmid_lookup not written: ${(err as Error).message}`);
  }
}

/** The run's DOI → PMID lookup over every DOI-only work. Never throws: an NCBI
 *  outage logs its counts and returns what was answered (possibly nothing).
 *  Only DOIs no earlier run answered are looked up. */
async function resolveWorkPmids(
  facts: Map<string, RecordFacts>,
): Promise<Map<string, string | null>> {
  const dois = doisToResolve(facts.values());
  const resolver = createPmidResolver({
    apiKey: process.env.NCBI_API_KEY,
    seed: await loadKeptPmids(),
  });
  let resolved = new Map<string, string | null>();
  try {
    resolved = await resolver.resolve(dois);
  } catch (err) {
    // The resolver does not throw; belt and braces, so a bug here never blocks the write.
    console.warn(`DOI → PMID lookup failed: ${(err as Error).message}`);
  }
  if (!dryRun) await keepPmids(resolver.fresh());
  const st = resolver.stats;
  console.log(
    `DOI → PMID: ${dois.length} DOI-only DOIs, ${st.cached} answered by earlier runs, ${[...resolved.values()].filter(Boolean).length} resolved (${st.byIdconv} PMC ID converter, ${st.byAid} PubMed [aid]), ${st.unresolved} unresolved (${dois.length - resolved.size} never answered: status unknown), ${st.failedBatches} failed batches${st.gaveUp ? " (NCBI unreachable: stopped early, the rest stay unknown)" : ""}`,
  );
  return resolved;
}

/** ReCiter's assertions on the given PMIDs per scholar, from reciterdb
 *  `person_article`: LOWERCASE cwid → PMID → assertion. Null when reciterdb
 *  cannot be read (unset credentials, unreachable): the statuses are then
 *  unknown, and the run still writes its evidence. */
async function loadReciterAssertions(
  pmidsByCwid: Map<string, Set<string>>,
): Promise<Map<string, Map<string, ReciterAssertion>> | null> {
  const out = new Map<string, Map<string, ReciterAssertion>>();
  const cwids = [...pmidsByCwid.keys()].filter((c) => (pmidsByCwid.get(c)?.size ?? 0) > 0);
  try {
    for (const part of chunk(cwids, RECITER_CWID_BATCH)) {
      const pmids = [...new Set(part.flatMap((c) => [...pmidsByCwid.get(c)!]))].map(Number);
      for (const ids of chunk(pmids, RECITER_PMID_BATCH)) {
        const rows = (await withReciterConnection((conn) =>
          conn.query(
            `SELECT personIdentifier, pmid, userAssertion
               FROM person_article
              WHERE personIdentifier IN (?) AND pmid IN (?)`,
            [part, ids],
          ),
        )) as Array<{ personIdentifier: string; pmid: number | string; userAssertion: unknown }>;
        for (const r of rows) {
          const cwid = r.personIdentifier?.trim().toLowerCase();
          const pmid = String(Number(r.pmid));
          if (!cwid || !/^\d+$/.test(pmid) || pmid === "0") continue;
          const m = out.get(cwid) ?? new Map<string, ReciterAssertion>();
          const a = reciterAssertionOf(r.userAssertion);
          // Two rows for one pair: ACCEPTED beats REJECTED beats pending.
          const rank = { ACCEPTED: 0, REJECTED: 1, PENDING: 2 } as const;
          const prev = m.get(pmid);
          if (!prev || rank[a] < rank[prev]) m.set(pmid, a);
          out.set(cwid, m);
        }
      }
    }
  } catch (err) {
    console.warn(
      `ReCiter assertions unavailable (${(err as Error).message}); new works keep a PMID-less status only`,
    );
    return null;
  }
  const n = [...out.values()].reduce((t, m) => t + m.size, 0);
  console.log(
    `ReCiter assertions: ${n} (scholar, PMID) rows for ${out.size} of ${cwids.length} scholars`,
  );
  return out;
}

type BylineDbRow = {
  personIdentifier: string | null;
  pmid: number | string;
  orcid: string | null;
  userAssertion: unknown;
};

/** The rows that carry a usable iD; the others are left out. Pure. */
const bylineRowsOf = (rows: readonly BylineDbRow[], source: BylineRow["source"]): BylineRow[] =>
  rows.flatMap((r) => {
    const orcid = r.orcid?.trim().toUpperCase() ?? "";
    const pmid = String(Number(r.pmid));
    return r.personIdentifier && ORCID_PATTERN.test(orcid) && /^[1-9]\d*$/.test(pmid)
      ? [
          {
            cwid: r.personIdentifier,
            pmid,
            orcid,
            assertion: reciterAssertionOf(r.userAssertion),
            source,
          },
        ]
      : [];
  });

/** Every iD PubMed prints on the author entry ReCiter marks as the person, with
 *  ReCiter's assertion on the paper. A paper where ReCiter marks more than one entry
 *  is left out: the iD could be a same-name coauthor's. One scan of
 *  `person_article_author` (no index on `orcid`), about 40 s. Null when reciterdb
 *  cannot be read, or reads short: a missing row can be the rejection or the rival
 *  claim that contests an iD, so a partial read could RAISE a band. */
export async function loadBylineRows(floor = BYLINE_ROW_FLOOR): Promise<BylineRow[] | null> {
  try {
    // targetAuthor is stored '1' or '1\r' (the importer's CR).
    const rows = (await withReciterConnection((conn) =>
      conn.query({
        sql: `SELECT a.personIdentifier, a.pmid, a.orcid, p.userAssertion
           FROM person_article_author a
           JOIN person_article p
             ON p.personIdentifier = a.personIdentifier AND p.pmid = a.pmid
          WHERE a.targetAuthor LIKE '1%' AND a.orcid <> ''
            AND COALESCE(p.targetAuthorCount, 1) <= 1`,
        timeout: BYLINE_QUERY_TIMEOUT_MS,
      }),
    )) as BylineDbRow[];
    const out = bylineRowsOf(rows, "pubmed");
    console.log(`byline iDs: ${out.length} of ${rows.length} rows read`);
    if (out.length < floor) {
      console.warn(`byline iDs: fewer than ${floor} rows, a short read; no byline evidence this run`);
      return null;
    }
    return out;
  } catch (err) {
    console.warn(`byline iDs unavailable (${(err as Error).message}); no byline evidence this run`);
    return null;
  }
}

/** The slots ReCiterDB's collectArticleOrcids.py asks Crossref about (the conditions are
 *  its SLOTS_SQL), each with the answer, plus the answered slots PubMed has printed an iD
 *  on since. `answered`: Crossref has a record, for this DOI and byline position. */
const CROSSREF_SLOTS_SQL = `SELECT a.personIdentifier, a.pmid, p.userAssertion,
       IF(c.found = 1 AND c.author_rank = a.\`rank\` AND c.doi = LOWER(TRIM(p.doi)), 1, 0) AS answered,
       c.orcid, TIMESTAMPDIFF(HOUR, c.fetched_at, UTC_TIMESTAMP()) AS ageHours
  FROM scholar_active s
  JOIN person_article_author a ON a.personIdentifier = s.cwid
  JOIN person_article p ON p.personIdentifier = a.personIdentifier AND p.pmid = a.pmid
  LEFT JOIN pubsource_article_orcid c
    ON c.personIdentifier = a.personIdentifier AND c.pmid = a.pmid AND c.source = 'crossref'
 WHERE a.targetAuthor LIKE '1%' AND COALESCE(p.targetAuthorCount, 1) <= 1
   AND p.userAssertion IN ('ACCEPTED', 'REJECTED') AND p.doi LIKE '10.%'
   AND INSTR(a.personIdentifier, '_') = 0
   AND (COALESCE(a.orcid, '') = '' OR c.orcid IS NOT NULL)`;

/** Everyone who accepted an author entry Crossref prints an iD on. The slots above are
 *  active scholars' only: this adds the people who have left since they were asked about,
 *  and anyone else whose accepted entry is the same one. */
const CROSSREF_HOLDERS_SQL = `SELECT b.personIdentifier, c.pmid, c.orcid, q.userAssertion
  FROM pubsource_article_orcid c
  JOIN person_article_author a
    ON a.personIdentifier = c.personIdentifier AND a.pmid = c.pmid AND a.\`rank\` = c.author_rank
  JOIN person_article p ON p.personIdentifier = c.personIdentifier AND p.pmid = c.pmid
  JOIN person_article_author b
    ON b.pmid = c.pmid AND b.\`rank\` = c.author_rank
  JOIN person_article q ON q.personIdentifier = b.personIdentifier AND q.pmid = b.pmid
 WHERE c.source = 'crossref' AND c.orcid IS NOT NULL
   AND a.targetAuthor LIKE '1%' AND COALESCE(p.targetAuthorCount, 1) <= 1
   AND p.userAssertion = 'ACCEPTED' AND c.doi = LOWER(TRIM(p.doi))
   AND b.targetAuthor LIKE '1%' AND COALESCE(q.targetAuthorCount, 1) <= 1
   AND q.userAssertion = 'ACCEPTED'`;

type CrossrefSlotRow = BylineDbRow & {
  answered: number | bigint;
  ageHours: number | bigint | null;
};

/** Crossref's iD for the same author entries (`pubsource_article_orcid`). Null, so PubMed
 *  alone, when it cannot be read, too few slots are answered, too many are still due, or
 *  nothing was asked lately (stored rows are never deleted: their count alone would
 *  still pass long after the collector stopped). */
export async function loadCrossrefBylineRows(
  floor = CROSSREF_ANSWERED_FLOOR,
): Promise<BylineRow[] | null> {
  try {
    const [slots, holders] = await withReciterConnection(async (conn) => {
      const read = (sql: string) => conn.query({ sql, timeout: BYLINE_QUERY_TIMEOUT_MS });
      return [
        (await read(CROSSREF_SLOTS_SQL)) as CrossrefSlotRow[],
        (await read(CROSSREF_HOLDERS_SQL)) as BylineDbRow[],
      ];
    });
    const answered = slots.filter((r) => Number(r.answered) === 1);
    const due = slots.length - answered.length;
    const ages = slots.flatMap((r) => (r.ageHours === null ? [] : [Number(r.ageHours)]));
    const newest = ages.reduce((a, b) => Math.min(a, b), Infinity);
    const own = bylineRowsOf(answered, "crossref");
    // The holders repeat the scholars' own accepted rows: `indexBylines` merges them.
    const out = [...own, ...bylineRowsOf(holders, "crossref")];
    console.log(
      `Crossref byline iDs: ${own.length} (${holders.length} accepted claims, anyone's); ${answered.length} of ${slots.length} slots answered, ${due} due, newest ${newest} h old`,
    );
    const refused =
      answered.length < floor
        ? `fewer than ${floor} slots answered`
        : due > slots.length * CROSSREF_DUE_SHARE
          ? `more than ${CROSSREF_DUE_SHARE * 100}% of the slots are due`
          : newest > CROSSREF_MAX_AGE_HOURS
            ? `nothing asked for ${newest} hours`
            : null;
    if (refused) {
      console.warn(`Crossref byline iDs: ${refused}; PubMed alone this run`);
      return null;
    }
    return out;
  } catch (err) {
    console.warn(
      `Crossref byline iDs unavailable (${(err as Error).message}); PubMed alone this run`,
    );
    return null;
  }
}

const maxRecords = Number(process.env.ORCID_EVIDENCE_MAX_RECORDS);
// A truncated iD list is a local smoke only: the delete pass would remove every
// evidence row the sample did not cover, so the knob forces a dry run.
const dryRun =
  process.argv.includes("--dry-run") ||
  process.env.ORCID_EVIDENCE_DRY_RUN === "1" ||
  maxRecords > 0;

/** `--people-only`: rate the people with no profile and nothing else, a few
 *  minutes instead of the whole run. Throws (non-zero exit) when the rating
 *  cannot be written; no EtlRun row, so freshness still waits for a full run. */
const peopleOnly = process.argv.includes("--people-only");
async function peopleOnlyMain(): Promise<number> {
  await initOrcidAuth();
  return (await ratePeople({ known: new Map(), dryRun })).length;
}

/** NetID → every department Cornell's directory lists for the person, from the table
 *  etl/ithaca-roster reads. Empty when reciterdb cannot be read: the pairs are then
 *  compared with `scholar.primary_department` alone, which can only rate them lower. */
async function loadIthacaDepartments(): Promise<Map<string, string[]>> {
  try {
    const rows = (await withReciterConnection((conn) =>
      conn.query(`SELECT netid, all_departments FROM identity_cornell WHERE all_departments <> ''`),
    )) as Array<{ netid: string; all_departments: string }>;
    // "|Worker Institute|Industrial Relations|"
    return new Map(
      rows.map((r) => [
        r.netid.trim().toLowerCase(),
        r.all_departments.split("|").map((d) => d.trim()).filter(Boolean),
      ]),
    );
  } catch (err) {
    console.warn(`Cornell directory departments unavailable (${(err as Error).message})`);
    return new Map();
  }
}

/** Rating people with no profile never fails the scholars' run: last week's stand. */
async function ratePeopleStep(known: ReadonlyMap<string, RecordFacts>): Promise<void> {
  try {
    await ratePeople({ known, dryRun });
  } catch (err) {
    console.warn(`person_orcid_evidence NOT refreshed, old rows kept: ${(err as Error).message}`);
  }
}

async function main(): Promise<number> {
  await initOrcidAuth();

  const scholars = await db.write.scholar.findMany({
    select: {
      cwid: true,
      email: true,
      fullName: true,
      preferredName: true,
      orcid: true,
      status: true,
      deletedAt: true,
      campus: true,
      primaryTitle: true,
      primaryDepartment: true,
      division: { select: { name: true } },
    },
  });
  // WCM: active scholars. Cornell Ithaca rows join the scored population with
  // ITHACA_ORCID_CURATION; `active` stays the WCM universe for rival claimants.
  const active = scholars.filter((s) => s.status === "active" && !s.deletedAt);
  const ithacaOn = process.env.ITHACA_ORCID_CURATION === "on";
  const ithaca = ithacaOn
    ? scholars.filter((s) => s.campus === "ithaca" && s.status === "external" && !s.deletedAt)
    : [];
  // A Cornell Ithaca row linked to an active WCM row: the person is scored once,
  // under the CWID, on both rows' candidates and email addresses.
  const links = ithacaOn ? await linkedNetids(db.write) : new Map<string, string>();
  const cornellEmail = new Map(
    ithaca.flatMap((s) => (links.has(s.cwid) ? [[links.get(s.cwid)!, s.email] as const] : [])),
  );
  const departments = ithacaOn ? await loadIthacaDepartments() : new Map<string, string[]>();
  const byCwid = new Map(
    [...active, ...ithaca].map((s) => [
      s.cwid,
      {
        ...s,
        cornellEmail: cornellEmail.get(s.cwid) ?? null,
        departments: s.campus === "ithaca" ? departments.get(s.cwid.toLowerCase()) : undefined,
      },
    ]),
  );
  const dismissed = new Set(
    (await db.write.orcidDismissal.findMany({ select: { cwid: true, orcid: true } })).map(
      (d) => `${d.cwid}|${d.orcid}`,
    ),
  );

  // 1. Population: distinct non-dismissed candidate pairs of active scholars.
  //    "On file" is `scholar.orcid`.
  // Taken before the population is read: a row written after this (a librarian's
  // "Send to the queue" first look, `queueFromLookup`) may name a pair this run
  // never saw, so the mirror in step 6 leaves it for the next run.
  const populationReadAt = new Date();
  const seen = new Set<string>();
  const pairs: Array<{ cwid: string; orcid: string }> = [];
  const sources = new Map<string, string[]>();
  // `cwid|orcid` → papers carrying the iD that ReCiter rejected for the person.
  const rpmRejected = new Map<string, number>();
  const candidates = candidatesByPerson(
    await db.write.orcidCandidate.findMany({
      select: { cwid: true, orcid: true, source: true, articlesRejected: true },
    }),
    links,
    dismissed,
  );
  if (links.size > 0)
    console.log(`${links.size} Cornell Ithaca rows scored under their linked CWID`);
  for (const c of candidates) {
    const k = `${c.cwid}|${c.orcid}`;
    if (dismissed.has(k) || !byCwid.has(c.cwid)) continue;
    if (c.source === "rpm_inferred" && c.articlesRejected > 0)
      rpmRejected.set(k, c.articlesRejected);
    if (!(sources.get(k) ?? []).includes(c.source))
      sources.set(k, [...(sources.get(k) ?? []), c.source]);
    if (seen.has(k)) continue;
    seen.add(k);
    pairs.push({ cwid: c.cwid, orcid: c.orcid });
  }
  // 1b. ORCID_EVIDENCE_ON_FILE: each scholar's iD on file is scored too. The ones
  //     no candidate row names join after the deprecated pass below (a merged iD
  //     on file is not scored, and never becomes a suggestion from this).
  const scoreOnFile = isEvidenceOnFileEnabled();
  const onFileExtra = scoreOnFile ? onFileOnlyPairs(byCwid.values(), seen, dismissed) : [];
  if (pairs.length === 0)
    throw new Error("0 candidate iDs — orcid_candidate is empty; refusing to mirror");
  let ids = [...new Set([...pairs, ...onFileExtra].map((p) => p.orcid))];
  if (maxRecords > 0 && ids.length > maxRecords) {
    console.log(
      `ORCID_EVIDENCE_MAX_RECORDS=${maxRecords}: truncating ${ids.length} iDs (dry run forced)`,
    );
    ids = ids.slice(0, maxRecords);
  }
  console.log(`${pairs.length} candidate pairs, ${ids.length} distinct iDs`);

  // 2. One /record per iD.
  const facts = new Map<string, ReturnType<typeof recordFacts>>();
  const deprecated = new Map<string, string | null>();
  let failed = 0;
  // Past this many failures the run refuses to mirror, so the fetch stops there.
  const maxFailed = Math.max(RECORD_FAIL_FLOOR, Math.ceil(RECORD_FAIL_SHARE * ids.length));
  const outage = () =>
    new Error(
      `${failed} of ${ids.length} /record fetches failed after retries (> ${maxFailed}) — an ORCID outage, refusing to mirror`,
    );
  const fetchAll = async (list: string[]) => {
    for (const orcid of list) {
      if (facts.has(orcid) || deprecated.has(orcid)) continue;
      try {
        facts.set(orcid, recordFacts(orcid, await fetchRecord(orcid)));
      } catch (err) {
        // A merged record: not a failure, and never scored as itself.
        if (err instanceof OrcidDeprecatedError) {
          deprecated.set(orcid, err.primary);
          continue;
        }
        // Auth/blocking: every further call fails the same way — stop before the write.
        if (err instanceof OrcidHttpError && (err.status === 401 || err.status === 403)) {
          throw new Error(
            `ORCID refused /record (HTTP ${err.status}) — aborting before the write`,
            {
              cause: err,
            },
          );
        }
        failed++;
        if (failed <= 3)
          console.warn(`record fetch failed for ${orcid}: ${(err as Error).message}`);
        if (failed > maxFailed) throw outage();
      }
    }
  };
  await fetchAll(ids);
  if (deprecated.size > 0) {
    const sub = substituteDeprecated(pairs, deprecated, dismissed, sources);
    pairs.splice(0, pairs.length, ...sub.pairs);
    // A rejection recorded against a merged iD contests the primary it moved to.
    for (const [k, n] of [...rpmRejected]) {
      const [cwid, orcid] = k.split("|") as [string, string];
      const primary = deprecated.get(orcid);
      if (primary)
        rpmRejected.set(`${cwid}|${primary}`, Math.max(n, rpmRejected.get(`${cwid}|${primary}`) ?? 0));
    }
    // Primaries this run has not fetched yet (they were not candidates themselves).
    await fetchAll([...new Set(pairs.map((p) => p.orcid))]);
    console.log(
      `${deprecated.size} deprecated iDs: ${sub.replaced} pairs moved to the primary iD, ${sub.dropped} dropped (${[...deprecated].map(([d, p]) => `${d}->${p ?? "none"}`).join(", ")})`,
    );
  }
  const havePair = new Set(pairs.map((p) => `${p.cwid}|${p.orcid}`));
  const onFileOnly = new Set<string>();
  for (const p of onFileExtra) {
    const k = `${p.cwid}|${p.orcid}`;
    if (deprecated.has(p.orcid) || havePair.has(k)) continue;
    pairs.push(p);
    onFileOnly.add(k);
  }
  const onFile = new Set(
    pairs.filter((p) => byCwid.get(p.cwid)!.orcid === p.orcid).map((p) => `${p.cwid}|${p.orcid}`),
  );
  console.log(
    `${onFile.size} pairs already on file${scoreOnFile ? ` (ORCID_EVIDENCE_ON_FILE on: scored, ${onFileOnly.size} of them named by no candidate row)` : ""}`,
  );

  // 2b. DOI → PMID for works with a DOI and no PMID (v2.1 item 2). Never throws:
  //     a DOI the lookup never answered (an NCBI outage) gets status unknown,
  //     not "not in PubMed", and the run goes on.
  const resolution = await resolveWorkPmids(facts);
  for (const [orcid, f] of facts) facts.set(orcid, withResolvedPmids(f, resolution));

  // 3. Works for every scholar a rule reads: the pairs' scholars and their same-surname peers.
  const index = buildNameIndex(active);
  const needed = new Set(pairs.map((p) => p.cwid));
  for (const cwid of [...needed]) {
    const s = byCwid.get(cwid)!;
    for (const k of new Set([lastNameKey(fold(s.fullName)), lastNameKey(fold(s.preferredName))])) {
      for (const o of index.get(k) ?? []) needed.add(o.cwid);
    }
  }
  const works = await loadScholarWorkIds([...needed]);

  // 4. The scholars' own institution history (history_match), for the pairs' scholars.
  const pairCwids = [...new Set(pairs.map((p) => p.cwid))];
  const education: Array<{ cwid: string } & OwnDegree> = [];
  const appointments: Array<{ cwid: string; organization: string }> = [];
  for (const part of chunk(pairCwids, BATCH)) {
    education.push(
      ...(await db.write.education.findMany({
        where: { cwid: { in: part } },
        select: { cwid: true, institution: true, degree: true, year: true },
      })),
    );
    appointments.push(
      ...(await db.write.profileAppointment.findMany({
        where: { cwid: { in: part }, category: "EXTERNAL" },
        select: { cwid: true, organization: true },
      })),
    );
  }
  let identity = new Map<string, string[]>();
  try {
    identity = await loadIdentityInstitutions(new Set(pairCwids));
  } catch (err) {
    // Conservative on failure: without this source a pair can only score lower.
    console.warn(
      `ReCiter Identity institutions unavailable (${(err as Error).message}); history_match uses education + appointments only`,
    );
  }
  const stints = new Map<string, AppointmentYears[]>();
  for (const part of chunk(pairCwids, BATCH)) {
    const rows = await db.write.appointment.findMany({
      where: { cwid: { in: part } },
      select: { cwid: true, startDate: true, endDate: true },
    });
    for (const a of rows)
      stints.set(a.cwid, [
        ...(stints.get(a.cwid) ?? []),
        { start: a.startDate?.getUTCFullYear() ?? null, end: a.endDate?.getUTCFullYear() ?? null },
      ]);
  }
  const history = buildHistory({ education, appointments, identity });
  const degrees = new Map<string, OwnDegree[]>();
  for (const e of education) {
    const k = e.cwid.toLowerCase();
    degrees.set(k, [...(degrees.get(k) ?? []), e]);
  }
  console.log(
    `history: ${education.length} degrees, ${appointments.length} external appointments, ${identity.size} Identity records with institutions`,
  );

  // 4b. The pairs' scholars' publication titles (v2.1 item 3: title match of
  //     works with no id), and ReCiter's assertions on the records' PMIDs (item 4).
  const titles = new Map<string, ScholarTitle[]>();
  for (const part of chunk(pairCwids, BATCH)) {
    for (const r of await db.write.publicationAuthor.findMany({
      where: { cwid: { in: part } },
      select: { cwid: true, publication: { select: { pmid: true, title: true, year: true } } },
    })) {
      if (!r.cwid) continue;
      titles.set(r.cwid, [...(titles.get(r.cwid) ?? []), r.publication]);
    }
  }
  const pmidsByCwid = new Map<string, Set<string>>();
  for (const p of pairs) {
    const f = facts.get(p.orcid);
    if (!f) continue;
    const set = pmidsByCwid.get(p.cwid) ?? new Set<string>();
    for (const w of f.works) if (w.pmid) set.add(w.pmid);
    pmidsByCwid.set(p.cwid, set);
  }
  const reciter = await loadReciterAssertions(pmidsByCwid);

  // 4c. The iDs printed on the scholars' own bylines.
  const bylineRows = await loadBylineRows();
  const crossrefRows = bylineRows && (await loadCrossrefBylineRows());
  const bylines = bylineRows ? indexBylines(bylineRows, { dismissed, deprecated }) : undefined;
  const bylinesWithCrossref =
    bylineRows && crossrefRows
      ? indexBylines([...bylineRows, ...crossrefRows], { dismissed, deprecated })
      : undefined;
  // A linked Cornell Ithaca row is the same person, never a rival holder.
  const heldBy = heldByOrcid(
    scholars.filter((s) => !links.has(s.cwid)),
    deprecated,
  );

  const flags: BandFlags = {
    historyBand: isHistoryBandEnabled(),
    bylineBand: isBylineBandEnabled(),
    nameOnlyCap: isNameOnlyCapEnabled(),
    rpmRejectedContests: isRpmRejectedContestsEnabled(),
    titleSignal: isTitleSignalEnabled(),
    weillLineBand: isWeillLineBandEnabled(),
    uniqueNameBand: isUniqueNameBandEnabled(),
    uniqueNameOwnCampus: isUniqueNameOwnCampusEnabled(),
  };
  const scored = assembleEvidence({
    pairs,
    onFile,
    facts,
    scholars: byCwid,
    works,
    active,
    history,
    degrees,
    sources,
    titles,
    reciter: reciter ?? undefined,
    bylines,
    bylinesWithCrossref,
    heldBy,
    bylineCrossref: isBylineCrossrefEnabled(),
    rpmRejected,
    stints,
    ...flags,
    scoreOnFile,
    onFileOnly,
  });
  // Name counts for the pairs the unique-name rule could move, one ORCID search each,
  // flag on or off so the run can log the moves. A failed look-up leaves no count
  // and so no lift.
  // ponytail: asked again every run; keep the counts in a table if this step gets slow.
  let nameCountFailed = 0;
  for (const r of scored.filter(wantsNameCount)) {
    const n = scholarAskName(byCwid.get(r.cwid), r.evidenceDetail.names.orcid);
    if (!n) continue;
    try {
      r.evidenceDetail.nameCount = await nameCount(n.given, n.family);
      r.band = rowBand(r, flags);
    } catch {
      nameCountFailed++;
    }
  }
  const statusTotals: Record<string, number> = {};
  for (const r of scored) {
    if (r.onFile) continue;
    const ws = r.evidenceDetail.workStatus!;
    for (const [k, n] of Object.entries(ws.counts)) statusTotals[k] = (statusTotals[k] ?? 0) + n;
    statusTotals.unknown = (statusTotals.unknown ?? 0) + ws.unknown;
    statusTotals.accepted_in_reciter =
      (statusTotals.accepted_in_reciter ?? 0) + ws.acceptedInReciter;
    statusTotals.title_matched = (statusTotals.title_matched ?? 0) + ws.resolvedByTitle;
    statusTotals.pubmed_unknown = (statusTotals.pubmed_unknown ?? 0) + (ws.pubmedUnknown ?? 0);
  }
  console.log(`new works by ReCiter status (all rows): ${JSON.stringify(statusTotals)}`);

  // 5. Shared and byline papers' title, year, journal and DOI from our publications.
  const sharedPmids = [
    ...new Set(
      scored.flatMap((r) =>
        [...r.evidenceDetail.shared, ...(r.evidenceDetail.byline?.papers ?? [])].map((p) => p.pmid),
      ),
    ),
  ];
  const papers = new Map<
    string,
    { doi: string | null; title: string | null; year: number | null; journal: string | null }
  >();
  for (const part of chunk(sharedPmids, BATCH)) {
    for (const p of await db.write.publication.findMany({
      where: { pmid: { in: part } },
      select: { pmid: true, doi: true, title: true, year: true, journal: true },
    }))
      papers.set(p.pmid, { doi: p.doi, title: p.title, year: p.year, journal: p.journal });
  }
  // `rows`: the open candidates, which every check, log and the auto-confirm below
  // read. `allRows` adds the iDs on file (ORCID_EVIDENCE_ON_FILE) and is what is written.
  const allRows = withSharedPaperDetail(scored, papers);
  const rows = allRows.filter((r) => !r.onFile);
  if (scoreOnFile) {
    const held = allRows.filter((r) => r.onFile);
    console.log(
      `iDs on file scored: ${held.length} ${JSON.stringify(held.reduce<Record<string, number>>((m, r) => ((m[r.band] = (m[r.band] ?? 0) + 1), m), {}))}`,
    );
  }
  const byBand = rows.reduce<Record<string, number>>(
    (m, r) => ((m[r.band] = (m[r.band] ?? 0) + 1), m),
    {},
  );
  console.log(
    `${rows.length} evidence rows ${JSON.stringify(byBand)}; ${rows.filter((r) => r.historyMatch).length} with history_match (${rows.filter((r) => r.historyMatch && !r.instMatch).length} without inst_match); ${failed} record-fetch failures`,
  );
  console.log(
    `history band term ${isHistoryBandEnabled() ? "ON" : "off (ORCID_HISTORY_BAND)"}; band moves it makes: ${JSON.stringify(historyBandShift(rows, isBylineBandEnabled(), flags))}`,
  );
  const withByline = rows.filter((r) => (r.evidenceDetail.byline?.total ?? 0) > 0);
  console.log(
    `byline papers: ${withByline.length} rows with at least one (${withByline.filter((r) => bylineBandPapers(r.evidenceDetail.byline) === 0).length} contested); byline band term ${isBylineBandEnabled() ? "ON" : "off (ORCID_BYLINE_BAND)"}; band moves it makes: ${JSON.stringify(bylineBandShift(rows, isHistoryBandEnabled(), flags))}`,
  );
  if (bylines && bylinesWithCrossref)
    console.log(
      `Crossref bylines ${isBylineCrossrefEnabled() ? "ON" : "off (ORCID_BYLINE_CROSSREF)"}; band moves they make beyond PubMed's: ${JSON.stringify(bylineCrossrefShift(rows, { bylines, bylinesWithCrossref, heldBy }, isHistoryBandEnabled(), flags))}`,
    );
  console.log(
    `name-only cap ${flags.nameOnlyCap ? "ON" : "off (ORCID_NAME_ONLY_CAP)"}: ${rows.filter((r) => r.evidenceDetail.nameOnly).length} rows found by name search only; band moves it makes: ${JSON.stringify(nameOnlyCapShift(rows, flags))}`,
  );
  console.log(
    `ReCiter-rejected contest ${flags.rpmRejectedContests ? "ON" : "off (ORCID_RPM_REJECTED_CONTESTS)"}: ${rows.filter((r) => (r.evidenceDetail.rpmRejected ?? 0) > 0).length} rows with a rejected paper; band moves it makes: ${JSON.stringify(rpmRejectedShift(rows, flags))}`,
  );
  const titled = (result: "title_dept" | "title") =>
    rows.filter((r) => r.nameAgrees && r.evidenceDetail.titles?.result === result).length;
  console.log(
    `title signal ${flags.titleSignal ? "ON" : "off (ORCID_TITLE_SIGNAL)"}: ${rows.filter((r) => r.evidenceDetail.titles).length} rows with a title or department on a Cornell employment entry; names agree and title + department match ${titled("title_dept")}, title only ${titled("title")}; band moves it makes with the name-only cap on: ${JSON.stringify(titleSignalShift(rows, flags))}`,
  );
  console.log(
    `Weill Cornell line rule ${flags.weillLineBand ? "ON" : "off (ORCID_WEILL_LINE_BAND)"}: ${rows.filter((r) => r.evidenceDetail.weillLine).length} rows with a Weill Cornell line (${rows.filter((r) => r.evidenceDetail.weillLine?.dates).length} with our dates); band moves it makes: ${JSON.stringify(weillLineShift(rows, flags))}`,
  );
  console.log(
    `unique-name rule ${flags.uniqueNameBand ? "ON" : "off (ORCID_UNIQUE_NAME_BAND)"}: ${rows.filter((r) => r.evidenceDetail.nameCount !== undefined).length} rows with a name count (${rows.filter((r) => r.evidenceDetail.nameCount === 1).length} unique; ${nameCountFailed} look-ups failed, on-file rows included); band moves it makes: ${JSON.stringify(uniqueNameShift(rows, flags))}`,
  );
  console.log(
    `unique-name rule, own-campus line ${flags.uniqueNameOwnCampus ? "ON" : "off (ORCID_UNIQUE_NAME_OWN_CAMPUS)"}: ${rows.filter((r) => r.evidenceDetail.campusLine).length} rows with a line on the scholar's own campus; band moves it makes with the unique-name rule on: ${JSON.stringify(bandMoves(rows, { ...flags, uniqueNameBand: true, uniqueNameOwnCampus: false }, { ...flags, uniqueNameBand: true, uniqueNameOwnCampus: true }))}`,
  );
  console.log(
    `two-kinds rule: ${rows.filter((r) => r.evidenceDetail.unitMatch).length} rows naming our department or division; ${rows.filter(isTwoKindsStrong).length} with two or more kinds of evidence`,
  );
  const lifted = rows.filter((r) => {
    const without = { ...r, evidenceDetail: { ...r.evidenceDetail, degrees: undefined } };
    return rowBand(r, flags) !== rowBand(without, flags);
  });
  console.log(
    `degree rule: ${rows.filter((r) => r.evidenceDetail.degrees?.match).length} rows with our school, level and year, ${rows.filter((r) => r.evidenceDetail.degrees?.conflict).length} with a doctorate that is not ours; ${lifted.length} raised to Strong`,
  );
  if (rows.length === 0) throw new Error("0 evidence rows — refusing to mirror an empty set");

  // `held` spans every live row, so an iD confirmed on a Cornell Ithaca row blocks a
  // WCM auto-confirm of it too; only active WCM rows are eligible.
  // Verified only through the Cornell address: for a librarian, as every iD on a
  // Cornell Ithaca row is (Ithaca ORCID plan, decision 3).
  const ownVerified = new Set(
    rows
      .filter((r) => ownEmailVerified(r, byCwid.get(r.cwid)))
      .map((r) => `${r.cwid}|${r.orcid}`),
  );
  const plan = planAutoConfirm(
    rows,
    new Map(scholars.filter((s) => !s.deletedAt).map((s) => [s.cwid, s.orcid])),
    dismissed,
    new Set(active.filter((s) => s.campus === "wcm").map((s) => s.cwid)),
    sources,
  ).filter((p) => ownVerified.has(`${p.cwid}|${p.orcid}`));
  if (dryRun) {
    await autoConfirmStep(db.write, plan, { enabled: isEmailAutoconfirmEnabled(), dryRun });
    await ratePeopleStep(facts);
    console.log("--dry-run: nothing written.");
    return rows.length;
  }

  // 6. Mirror: upsert everything, then delete what this run did not compute.
  const now = new Date();
  // `changed_at` is written only with the flag on: off, the column is left as it is.
  const changedAt = scoreOnFile
    ? changedAtFor(
        allRows,
        await db.write.orcidCandidateEvidence.findMany({
          select: {
            cwid: true,
            orcid: true,
            band: true,
            competitor: true,
            nameAgrees: true,
            evidenceDetail: true,
            changedAt: true,
          },
        }),
        now,
      )
    : null;
  // 100 upserts per transaction: 500 took 5.2 s on staging 2026-12-20 and hit the
  // 5 s transaction limit (P2028), failing the weekly run.
  for (const batch of chunk(allRows, MIRROR_BATCH)) {
    await db.write.$transaction(
      batch.map((r) => {
        const data = {
          ...r,
          onFile: r.onFile === true,
          computedAt: now,
          ...(changedAt ? { changedAt: changedAt.get(`${r.cwid}|${r.orcid}`) ?? now } : {}),
        };
        return db.write.orcidCandidateEvidence.upsert({
          where: { cwid_orcid: { cwid: r.cwid, orcid: r.orcid } },
          create: data,
          update: data,
        });
      }),
    );
  }
  // Rows this run wrote carry `now`; rows written since the population was read
  // are not this run's to delete.
  const { count: removed } = await db.write.orcidCandidateEvidence.deleteMany({
    where: { computedAt: { lt: populationReadAt } },
  });
  // Queue age (v3 B1): first sighting only; never updated, never deleted.
  const { count: firstSeen } = await db.write.orcidPairSeen.createMany({
    data: rows.map((r) => ({ cwid: r.cwid, orcid: r.orcid, firstQueuedAt: now })),
    skipDuplicates: true,
  });
  console.log(`orcid_pair_seen: ${firstSeen} new pairs.`);
  console.log(
    `orcid_candidate_evidence mirrored: ${allRows.length} rows, ${removed} stale rows removed.`,
  );

  // 7. Email auto-confirm, after the evidence write.
  await autoConfirmStep(db.write, plan, { enabled: isEmailAutoconfirmEnabled(), dryRun, now });

  // 8. Alumni and people who have left.
  await ratePeopleStep(facts);
  return rows.length;
}

// Run only when invoked directly (`npm run etl:orcid-evidence` / the weekly task) — the
// module is also imported by its unit test for the pure transforms.
const isDirectInvocation =
  typeof process !== "undefined" &&
  process.argv[1] !== undefined &&
  import.meta.url === `file://${process.argv[1]}`;
if (isDirectInvocation) {
  // A dry run must not leave a green EtlRun row behind (freshness would read it as a real pass).
  (peopleOnly
    ? peopleOnlyMain().then((n) => console.log(`--people-only: ${n} rows rated.`))
    : dryRun
      ? main().then(() => undefined)
      : withEtlRun("ORCID-evidence", main))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    })
    .finally(async () => {
      await closeReciterPool().catch(() => undefined);
      await db.write.$disconnect();
    });
}
