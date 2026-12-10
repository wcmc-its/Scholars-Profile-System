/**
 * RPM byline ORCID -> Scholars (`ORCID_RPM_PROPOSAL`), the `rpm_proposal` source of
 * `etl/orcid-candidates` (Roadmap/rpm-orcid-to-scholars-not-in-scholars-plan.md,
 * step 3). A Publication Manager curator sends a (cwid, orcid) pair from the
 * /authorships ORCID panel; RPM writes it to reciterdb `rpm_orcid_proposal`.
 * Scholars decides it. RPM never confirms an iD itself.
 *
 * Each run:
 *   1. `person_orcid_proposal` <- `rpm_orcid_proposal`, full replace.
 *   2. Split on the live-scholar rule (a scholar row that is not soft-deleted,
 *      the set `scholar_active` exports):
 *        - live scholar -> `orcid_candidate`, source `rpm_proposal` (the To review
 *          path; `index.ts` writes these with its other sources).
 *        - anyone else  -> `person_orcid_candidate`, kind `reciter_person`, source
 *          `rpm_proposal`, ONLY when no row exists for the pair. Alumni evidence
 *          wins the row: `etl/orcid-registry/alumni.ts` takes over an
 *          `rpm_proposal` row for the same pair, and the loader still shows the
 *          RPM line beside it (it joins `person_orcid_proposal` for every row).
 *   3. Delete pass: `rpm_proposal` rows of `person_orcid_candidate` whose pair is
 *      no longer a non-scholar proposal, and only while undecided (no
 *      `person_orcid` / `person_orcid_dismissal` for the pair). A person who
 *      became a scholar moves to `orcid_candidate` this way.
 *   4. The record's names: for each such pair whose iD has no
 *      `orcid_registry_record` row, one `/record` fetch with the existing ORCID
 *      client, kept as that iD's registry row. A row the weekly sweep has not seen
 *      for RECORD_REFRESH_DAYS is fetched again, so the names don't go stale. A
 *      failed or rate-limited fetch is logged and tried again the next night; the
 *      row still shows.
 *
 * Decided pairs stay decided: the decision tables are keyed on the pair and are
 * never touched here, and the list reads them on every row.
 *
 * Off (`ORCID_RPM_PROPOSAL` not "on"): the source reads empty, so the mirror is
 * emptied and the delete pass removes every undecided `rpm_proposal` row. Not
 * ready (table, column or grant absent) or a failed read: logged, and nothing of
 * this source is written or removed.
 */
import type { PoolConnection } from "mariadb";

import { normalizeOrcid } from "@/lib/edit/orcid";
import type { RecordResponse } from "../orcid-registry/orcid-api";
import type { RegistryRecordRow } from "../orcid-registry/alumni";

export const RPM_PROPOSAL_SOURCE = "rpm_proposal";
export const RECITER_PERSON_KIND = "reciter_person";
/** reciterdb, written by Publication Manager (ReCiterDB setup v3.23). */
export const PROPOSAL_TABLE = "rpm_orcid_proposal";
/** ORCID `/record` fetches per run for iDs the registry sweep has not kept. */
export const MAX_RECORD_FETCHES = 50;
/** A kept record the weekly sweep has not seen for this long is fetched again. */
export const RECORD_REFRESH_DAYS = 30;
const NAME_MAX = 255;
const COLUMNS = [
  "cwid",
  "orcid",
  "pmid",
  "subject_name",
  "subject_title",
  "subject_department",
  "proposed_by",
  "proposed_at",
] as const;

/** `ORCID_RPM_PROPOSAL`: exactly "on" reads the source. */
export function isRpmProposalEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.ORCID_RPM_PROPOSAL === "on";
}

export type RawProposal = {
  cwid: string | null;
  orcid: string | null;
  pmid: number | bigint | string | null;
  subject_name: string | null;
  subject_title: string | null;
  subject_department: string | null;
  proposed_by: string | null;
  proposed_at: Date | string | null;
};

export type Proposal = {
  cwid: string;
  orcid: string;
  pmid: bigint | null;
  subjectName: string | null;
  subjectTitle: string | null;
  subjectDepartment: string | null;
  proposedBy: string;
  proposedAt: Date;
};

const clip = (s: string | null | undefined): string | null => s?.trim().slice(0, NAME_MAX) || null;
const pairKey = (cwid: string, orcid: string) => `${cwid}|${orcid}`;

/** Source rows -> proposals: lowercased cwid, the iD checked (format and checksum)
 *  and hyphenated upper-case, one per iD (the source's own unique key) and per
 *  pair. A row without a cwid, curator, time or a valid iD is counted, not kept. Pure. */
export function toProposals(raw: readonly RawProposal[]): { rows: Proposal[]; invalid: number } {
  const rows: Proposal[] = [];
  const seenOrcid = new Set<string>();
  let invalid = 0;
  for (const r of raw) {
    const cwid = String(r.cwid ?? "")
      .trim()
      .toLowerCase();
    const orcid = r.orcid ? normalizeOrcid(String(r.orcid)) : null;
    const proposedBy = String(r.proposed_by ?? "").trim();
    const proposedAt = r.proposed_at ? new Date(r.proposed_at) : null;
    const pmidText = r.pmid === null || r.pmid === undefined ? "" : String(r.pmid).trim();
    if (
      !cwid ||
      cwid.length > 32 ||
      !orcid ||
      !proposedBy ||
      !proposedAt ||
      Number.isNaN(proposedAt.getTime()) ||
      (pmidText !== "" && !/^\d{1,19}$/.test(pmidText)) ||
      seenOrcid.has(orcid)
    ) {
      invalid++;
      continue;
    }
    seenOrcid.add(orcid);
    rows.push({
      cwid,
      orcid,
      pmid: pmidText === "" ? null : BigInt(pmidText),
      subjectName: clip(r.subject_name),
      subjectTitle: clip(r.subject_title),
      subjectDepartment: clip(r.subject_department),
      proposedBy: proposedBy.slice(0, 64),
      proposedAt,
    });
  }
  return { rows, invalid };
}

/** What `orcid_candidate.source_detail` says for a scholar's proposal (≤100). Pure. */
export function proposalDetail(p: Pick<Proposal, "pmid">): string | null {
  return p.pmid === null ? null : `PMID ${p.pmid}`;
}

/** The live-scholar rule: a scholar's proposal goes to `orcid_candidate`, anyone
 *  else's to the Not in Scholars list. `live` holds lowercased cwids of scholar
 *  rows that are not soft-deleted. Pure. */
export function splitProposals(
  proposals: readonly Proposal[],
  live: ReadonlySet<string>,
): { scholar: Proposal[]; person: Proposal[] } {
  const scholar: Proposal[] = [];
  const person: Proposal[] = [];
  for (const p of proposals) (live.has(p.cwid) ? scholar : person).push(p);
  return { scholar, person };
}

export type PersonRow = { cwid: string; orcid: string; source: string };

/** The Not in Scholars writes. `existing`: every `person_orcid_candidate` row for
 *  the proposals' pairs (any source) and every `rpm_proposal` row. `decided`:
 *  `cwid|orcid` of pairs with a `person_orcid` or `person_orcid_dismissal` row.
 *   - create: a non-scholar proposal whose pair has no row at all.
 *   - remove: an `rpm_proposal` row whose pair is no longer a non-scholar
 *     proposal, unless decided.
 *  Pure. */
export function planPersonRows(
  person: readonly Proposal[],
  existing: readonly PersonRow[],
  decided: ReadonlySet<string>,
): { create: Proposal[]; remove: Array<{ cwid: string; orcid: string }>; keptDecided: number } {
  const have = new Set(existing.map((r) => pairKey(r.cwid.toLowerCase(), r.orcid)));
  const wanted = new Set(person.map((p) => pairKey(p.cwid, p.orcid)));
  const create = person.filter((p) => !have.has(pairKey(p.cwid, p.orcid)));
  const remove: Array<{ cwid: string; orcid: string }> = [];
  let keptDecided = 0;
  for (const r of existing) {
    if (r.source !== RPM_PROPOSAL_SOURCE) continue;
    const k = pairKey(r.cwid.toLowerCase(), r.orcid);
    if (wanted.has(k)) continue;
    if (decided.has(k)) keptDecided++;
    else remove.push({ cwid: r.cwid, orcid: r.orcid });
  }
  return { create, remove, keptDecided };
}

const affiliationNames = (
  groups: NonNullable<NonNullable<RecordResponse["activities-summary"]>["employments"]>,
): string[] =>
  (groups["affiliation-group"] ?? []).flatMap((g) =>
    (g.summaries ?? []).flatMap((s) =>
      Object.values(s ?? {}).flatMap((x) =>
        x?.organization?.name?.trim() ? [x.organization.name.trim()] : [],
      ),
    ),
  );

/** A `/record` response as an `orcid_registry_record` row, the shape the registry
 *  sweep keeps (names, institution names, whether an email is public; never the
 *  address). Pure. */
export function recordToRegistryRow(orcid: string, r: RecordResponse): RegistryRecordRow {
  const name = r.person?.name;
  const acts = r["activities-summary"];
  const institutions = [
    ...(acts?.employments ? affiliationNames(acts.employments) : []),
    ...(acts?.educations ? affiliationNames(acts.educations) : []),
  ];
  return {
    orcid,
    givenNames: clip(name?.["given-names"]?.value),
    familyNames: clip(name?.["family-name"]?.value),
    creditName: clip(name?.["credit-name"]?.value),
    otherNames: (r.person?.["other-names"]?.["other-name"] ?? [])
      .map((o) => o.content?.trim() ?? "")
      .filter(Boolean),
    institutionNames: [...new Set(institutions)],
    hasPublicEmail: (r.person?.emails?.email ?? []).some((e) => !!e.email?.trim()),
  };
}

/** Reads `rpm_orcid_proposal`, or the reason it cannot be read yet (table, column
 *  or grant absent). Any other failure is returned as a reason too: this source
 *  never fails the run or costs the other sources their mirror. */
export async function readProposals(
  conn: PoolConnection,
): Promise<RawProposal[] | { notReady: string }> {
  try {
    // information_schema lists only columns the connected user may read.
    const [{ c }] = (await conn.query(
      `SELECT COUNT(*) AS c FROM information_schema.columns
        WHERE table_schema = DATABASE() AND table_name = ?
          AND column_name IN (${COLUMNS.map(() => "?").join(",")})`,
      [PROPOSAL_TABLE, ...COLUMNS],
    )) as Array<{ c: number | bigint }>;
    if (Number(c) < COLUMNS.length)
      return {
        notReady: `${PROPOSAL_TABLE} not visible (table or column absent, or no SELECT grant)`,
      };
    return (await conn.query(
      `SELECT ${COLUMNS.join(", ")} FROM ${PROPOSAL_TABLE}`,
    )) as RawProposal[];
  } catch (err) {
    return { notReady: `read failed: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** Everything the person side reads and writes, so the tests can stand in for the database. */
export type ProposalStore = {
  replaceProposals(rows: Proposal[]): Promise<void>;
  /** `person_orcid_candidate` rows for these pairs (any source), plus every `rpm_proposal` row. */
  personRows(pairs: Array<{ cwid: string; orcid: string }>): Promise<PersonRow[]>;
  /** `cwid|orcid` of the pairs among these with a decision. */
  decidedPairs(pairs: Array<{ cwid: string; orcid: string }>): Promise<Set<string>>;
  createPersonRows(rows: Proposal[], now: Date): Promise<void>;
  removePersonRows(pairs: Array<{ cwid: string; orcid: string }>): Promise<number>;
  /** The iDs among these to fetch: no `orcid_registry_record` row first, then rows
   *  last seen before `staleBefore`. */
  recordsToFetch(orcids: string[], staleBefore: Date): Promise<string[]>;
  saveRecord(row: RegistryRecordRow, now: Date): Promise<void>;
  fetchRecord(orcid: string): Promise<RecordResponse>;
};

/** Steps 1, 3 and 4 for the non-scholar side (the scholar side is `index.ts`'s
 *  `orcid_candidate` mirror). */
export async function mirrorPersonProposals(
  store: ProposalStore,
  proposals: Proposal[],
  live: ReadonlySet<string>,
  now: Date = new Date(),
): Promise<{
  created: number;
  removed: number;
  keptDecided: number;
  fetched: number;
  fetchFailed: number;
}> {
  await store.replaceProposals(proposals);
  const { person } = splitProposals(proposals, live);
  const existing = await store.personRows(person.map((p) => ({ cwid: p.cwid, orcid: p.orcid })));
  const rpmRows = existing.filter((r) => r.source === RPM_PROPOSAL_SOURCE);
  const decided = await store.decidedPairs(rpmRows.map((r) => ({ cwid: r.cwid, orcid: r.orcid })));
  const plan = planPersonRows(person, existing, decided);
  await store.createPersonRows(plan.create, now);
  const removed = plan.remove.length > 0 ? await store.removePersonRows(plan.remove) : 0;

  // The record's names, one fetch per iD the sweep has not kept (or has not seen
  // for RECORD_REFRESH_DAYS, so names don't go stale). Never fatal.
  let fetched = 0;
  let fetchFailed = 0;
  const staleBefore = new Date(now.getTime() - RECORD_REFRESH_DAYS * 86_400_000);
  const missing = (
    await store.recordsToFetch([...new Set(person.map((p) => p.orcid))], staleBefore)
  ).slice(0, MAX_RECORD_FETCHES);
  for (const orcid of missing) {
    try {
      await store.saveRecord(recordToRegistryRow(orcid, await store.fetchRecord(orcid)), now);
      fetched++;
    } catch (err) {
      fetchFailed++;
      console.warn(
        `rpm_proposal: ORCID record ${orcid} not fetched (${err instanceof Error ? err.message : String(err)}); the row shows without its record names, retried next run.`,
      );
    }
  }
  return {
    created: plan.create.length,
    removed,
    keptDecided: plan.keptDecided,
    fetched,
    fetchFailed,
  };
}
