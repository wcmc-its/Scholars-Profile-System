/**
 * ORCID evidence for people with no Scholars profile (alumni, and people who have
 * left): `person_orcid_evidence`, one row per `person_orcid_candidate` or
 * `person_orcid_tie` pair. Last step of etl:orcid-evidence, because accepted
 * papers of people who are not in Scholars exist only in reciterdb.
 *
 * BAND, first match wins (checked 2026-12-16 on 5,931 swept records: where both
 * sides have papers, 308 of 337 department-and-date matches share one):
 *   - strong   a full given name in common, and 3+ shared papers, or one WCM line
 *              on the record whose department matches ours and whose start or end
 *              is within a year of ours, or a Weill Cornell line (not plain
 *              "Cornell") with those dates or one shared paper. Not when the same
 *              iD is as good for someone else, or the person has a second iD as good,
 *              or it rests on dates alone and reciterdb `identity` holds someone
 *              else of that name who is not on this list (2026-12-31: two records
 *              rated Strong for a namesake of the student they belong to).
 *   - moderate any shared paper, or the department, or the dates, or a case
 *              that missed strong only on the name or a rival.
 *   - weak     the name only.
 *
 * TIES. A name that fits several people is settled when exactly one of them is
 * strong: that pair is copied to `person_orcid_candidate` (source `registry_tie`).
 * The others stay in the tie table, which no screen reads.
 */
import { fold } from "@/etl/orcid-registry/index";
import {
  fetchRecord,
  OrcidDeprecatedError,
  OrcidHttpError,
} from "@/etl/orcid-registry/orcid-api";
import { indexScholarWorks, sharedPapers } from "@/etl/orcid-registry/pure";
import { db } from "@/lib/db";
import { withReciterConnection } from "@/lib/sources/reciterdb";

import type { OrcidAffiliation } from "./institution-match";
import { normalizeDoi } from "./pubmed-resolve";
import {
  instMatchFacts,
  isWeillCornellOrg,
  MIN_SHARED,
  recordFacts,
  type RecordFacts,
} from "./pure";

export { isWeillCornellOrg };

export const TIE_SOURCE = "registry_tie";
const BATCH = 500;
const RECITER_BATCH = 200;
/** Papers kept in `detail`; `shared` has the full count. */
const PAPER_CAP = 100;
const FAIL_SHARE = 0.02;
const FAIL_FLOOR = 2;

export type PersonBand = "strong" | "moderate" | "weak";
/** A time at WCM as our tables hold it: an appointment, or a program. */
export type Stint = { unit: string; start: number | null; end: number | null };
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
export type PersonPair = {
  cwid: string;
  orcid: string;
  givenAgrees: string;
  tie: boolean;
  personKind: string;
};
export type PersonEvidenceRow = {
  cwid: string;
  orcid: string;
  band: PersonBand;
  shared: number;
  detail: PersonEvidenceDetail;
};

const key = (cwid: string) => cwid.trim().toLowerCase();

/** Words that name no particular unit. */
const GENERIC = new Set(
  "and of the in for department division program school graduate medicine medical medicina center institute clinical research doctor doctoral postdoctoral sciences science studies weill cornell university college".split(
    " ",
  ),
);
const unitWords = (s: string | null | undefined) =>
  new Set(
    fold(s ?? "")
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter((w) => w.length > 3 && !GENERIC.has(w)),
  );
const isPlainMedicine = (s: string | null | undefined) =>
  /^(department of )?medicine$/i.test((s ?? "").trim());

/** The record's WCM line that agrees best with any of the person's stints. Unit and
 *  dates must come from the SAME stint and the same line. Pure. */
export function bestWcmLine(orgs: OrcidAffiliation[], stints: Stint[]): WcmLine | null {
  let best: WcmLine | null = null;
  const score = (l: WcmLine | null) =>
    l === null
      ? -1
      : (l.unitMatches && l.datesMatch ? 2 : 0) +
        Number(l.unitMatches || l.datesMatch) +
        (l.weill ? 0.5 : 0);
  const near = (a: number | null, b: number | null) => a !== null && b !== null && Math.abs(a - b) <= 1;
  for (const o of orgs) {
    const pair = instMatchFacts({ emails: [], orgs: [o] }).pairs[0];
    if (!pair) continue;
    const words = unitWords(`${o.department ?? ""} ${o.title ?? ""}`);
    const base = {
      org: o.name,
      department: o.department ?? null,
      title: o.title ?? null,
      start: o.start,
      end: o.end,
      weill: isWeillCornellOrg(o.name, pair.ours.name),
    };
    const lines: WcmLine[] = [{ ...base, unitMatches: false, datesMatch: false }];
    for (const s of stints)
      lines.push({
        ...base,
        unitMatches:
          [...unitWords(s.unit)].some((w) => words.has(w)) ||
          (isPlainMedicine(s.unit) && isPlainMedicine(o.department)),
        datesMatch: near(o.start, s.start) || near(o.end, s.end),
      });
    for (const l of lines) if (score(l) > score(best)) best = l;
  }
  return best;
}

type Scored = PersonPair & { shared: PersonPaper[]; line: WcmLine | null };

type IdentityName = { cwid: string; givenName: string | null; surname: string | null };

/** For each of `cwids`, everyone else in `identity` with the same surname and first
 *  given name. No entry when there is nobody. Pure. */
export function namesakesOf(people: IdentityName[], cwids: string[]): Map<string, Set<string>> {
  const byName = new Map<string, Set<string>>();
  const nameOf = new Map<string, string>();
  for (const p of people) {
    const given = fold(p.givenName ?? "").trim().split(/\s+/)[0];
    const last = fold(p.surname ?? "").trim();
    if (!given || !last) continue;
    const name = `${given}|${last}`;
    nameOf.set(key(p.cwid), name);
    byName.set(name, (byName.get(name) ?? new Set()).add(key(p.cwid)));
  }
  const out = new Map<string, Set<string>>();
  for (const c of cwids.map(key)) {
    const others = new Set(byName.get(nameOf.get(c) ?? ""));
    others.delete(c);
    if (others.size > 0) out.set(c, others);
  }
  return out;
}

/** Bands for every pair, rivals included. `namesakes`: `namesakesOf`. Pure. */
export function bandPeople(
  pairs: Scored[],
  namesakes: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
): PersonEvidenceRow[] {
  const clear = (p: Scored) =>
    p.shared.length >= MIN_SHARED ||
    (p.line?.unitMatches === true && p.line.datesMatch) ||
    // A Weill Cornell line counts with our dates or one shared paper (Paul 2026-12-21;
    // on prod's decided pairs: 97 confirmed, 0 rejected). Not a plain "Cornell" line:
    // an Ithaca degree matched one rejected pair on its end year.
    (p.line?.weill === true && (p.line.datesMatch || p.shared.length >= 1));
  const would = pairs.filter((p) => clear(p) && p.givenAgrees === "full");
  const count = (of: (p: Scored) => string) => {
    const m = new Map<string, number>();
    for (const p of would) m.set(of(p), (m.get(of(p)) ?? 0) + 1);
    return m;
  };
  const perOrcid = count((p) => p.orcid);
  const perCwid = count((p) => key(p.cwid));
  // Dates alone fit a namesake as well. One this iD was already rated for is a rival
  // above, not a stranger.
  const rated = new Set(pairs.map((p) => `${key(p.cwid)}|${p.orcid}`));
  const stranger = (p: Scored) =>
    p.shared.length === 0 &&
    !p.line?.unitMatches &&
    [...(namesakes.get(key(p.cwid)) ?? [])].some((c) => !rated.has(`${c}|${p.orcid}`));
  return pairs.map((p) => {
    const rival = (perOrcid.get(p.orcid) ?? 0) > 1 || (perCwid.get(key(p.cwid)) ?? 0) > 1;
    const heldBack = !clear(p) ? null : p.givenAgrees !== "full" ? "initial_only" : rival ? "rival" : stranger(p) ? "namesake" : null;
    const some = p.shared.length > 0 || p.line?.unitMatches === true || p.line?.datesMatch === true;
    return {
      cwid: p.cwid,
      orcid: p.orcid,
      band: clear(p) && heldBack === null ? "strong" : some ? "moderate" : "weak",
      shared: p.shared.length,
      detail: { papers: p.shared.slice(0, PAPER_CAP), line: p.line, heldBack },
    };
  });
}

/** Tied pairs the evidence settled. A strong band already means no rival is strong. Pure. */
export function settledTies(pairs: PersonPair[], rows: PersonEvidenceRow[]): PersonPair[] {
  const strong = new Set(rows.filter((r) => r.band === "strong").map((r) => `${r.cwid}|${r.orcid}`));
  return pairs.filter((p) => p.tie && strong.has(`${p.cwid}|${p.orcid}`));
}

const chunk = <T>(xs: T[], n: number): T[][] =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
const yearOf = (d: Date | null | undefined) => d?.getUTCFullYear() ?? null;

async function loadPairs(): Promise<PersonPair[]> {
  const select = { cwid: true, orcid: true, personKind: true, givenAgrees: true } as const;
  const [listed, ties, dismissed] = await Promise.all([
    // A settled tie is re-read from the tie table, so it is judged afresh.
    db.write.personOrcidCandidate.findMany({ where: { source: { not: TIE_SOURCE } }, select }),
    db.write.personOrcidTie.findMany({ select }),
    db.write.personOrcidDismissal.findMany({ select: { cwid: true, orcid: true } }),
  ]);
  const out = new Set(dismissed.map((d) => `${key(d.cwid)}|${d.orcid}`));
  return [
    ...listed.map((p) => ({ ...p, tie: false })),
    ...ties.map((p) => ({ ...p, tie: true })),
  ].filter((p) => {
    const k = `${key(p.cwid)}|${p.orcid}`;
    return !out.has(k) && out.add(k);
  });
}

async function loadStints(cwids: string[]): Promise<Map<string, Stint[]>> {
  const out = new Map<string, Stint[]>();
  const add = (cwid: string, s: Stint) => out.set(key(cwid), [...(out.get(key(cwid)) ?? []), s]);
  const [depts, divs] = await Promise.all([
    db.write.department.findMany({ select: { code: true, name: true } }),
    db.write.division.findMany({ select: { code: true, name: true } }),
  ]);
  const dept = new Map(depts.map((d) => [d.code, d.name]));
  const div = new Map(divs.map((d) => [d.code, d.name]));
  for (const part of chunk(cwids, BATCH)) {
    const mentee = { menteeCwid: { in: part } };
    const [appointments, postdoc, programs, phd, aoc] = await Promise.all([
      db.write.wcmAppointment.findMany({ where: { cwid: { in: part } } }),
      db.write.postdocMentorRelationship.findMany({ where: mentee }),
      db.write.studentPhdProgram.findMany({ where: { cwid: { in: part } } }),
      db.write.phdMentorRelationship.findMany({ where: mentee }),
      db.write.aocMentee.findMany({ where: mentee }),
    ]);
    for (const a of appointments)
      for (const unit of [div.get(a.divCode ?? ""), dept.get(a.deptCode ?? "")])
        if (unit) add(a.cwid, { unit, start: yearOf(a.startDate), end: yearOf(a.endDate) });
    for (const p of postdoc)
      add(p.menteeCwid, {
        unit: p.mentorDepartment ?? "",
        start: yearOf(p.startDate),
        end: yearOf(p.endDate),
      });
    for (const p of programs) add(p.cwid, { unit: p.program ?? "", start: null, end: yearOf(p.endDate) });
    for (const p of phd) add(p.menteeCwid, { unit: p.majorDesc ?? "", start: null, end: p.conferralYear });
    for (const a of aoc) add(a.menteeCwid, { unit: "", start: null, end: a.graduationYear });
  }
  return out;
}

type PaperRow = {
  personIdentifier: string;
  pmid: number | string;
  doi: string | null;
  articleTitle: string | null;
  articleYear: number | null;
  journalTitleVerbose: string | null;
};

async function loadAcceptedPapers(cwids: string[]): Promise<PaperRow[]> {
  const out: PaperRow[] = [];
  await withReciterConnection(async (conn) => {
    for (const part of chunk(cwids, RECITER_BATCH))
      out.push(
        ...((await conn.query(
          `SELECT personIdentifier, pmid, doi, articleTitle, articleYear, journalTitleVerbose
             FROM person_article
            WHERE userAssertion = 'ACCEPTED' AND personIdentifier IN (${part.map(() => "?").join(",")})`,
          part,
        )) as PaperRow[]),
      );
  });
  return out;
}

async function loadIdentityNames(): Promise<IdentityName[]> {
  let out: IdentityName[] = [];
  await withReciterConnection(async (conn) => {
    out = (await conn.query("SELECT cwid, givenName, surname FROM identity")) as IdentityName[];
  });
  return out;
}

/** The whole step. Throws, having written nothing, when ORCID or reciterdb cannot be
 *  read: last week's ratings stand. `known`: records the run already fetched. */
export async function ratePeople(opts: {
  known: ReadonlyMap<string, RecordFacts>;
  dryRun: boolean;
}): Promise<PersonEvidenceRow[]> {
  const pairs = await loadPairs();
  if (pairs.length === 0) {
    console.log("people with no profile: no pairs to rate");
    return [];
  }
  const cwids = [...new Set(pairs.map((p) => p.cwid))];
  const [stints, papers, identity] = await Promise.all([
    loadStints(cwids),
    loadAcceptedPapers(cwids),
    loadIdentityNames(),
  ]);
  if (papers.length === 0) throw new Error("reciterdb returned no accepted papers for anyone");
  if (identity.length === 0) throw new Error("reciterdb identity is empty: namesakes cannot be ruled out");
  const works = indexScholarWorks(
    papers.map((p) => ({
      cwid: key(p.personIdentifier),
      pmid: String(p.pmid),
      doi: normalizeDoi(p.doi),
    })),
  );
  const paperOf = new Map(papers.map((p) => [String(p.pmid), p]));

  const ids = [...new Set(pairs.map((p) => p.orcid))];
  const facts = new Map<string, RecordFacts>();
  let failed = 0;
  // Past this many failures the step writes nothing, so it stops there rather
  // than retrying the rest (2 h 21 min on 2026-12-20 for a result it threw away).
  const maxFailed = Math.max(FAIL_FLOOR, Math.ceil(FAIL_SHARE * ids.length));
  for (const orcid of ids) {
    const have = opts.known.get(orcid);
    if (have) {
      facts.set(orcid, have);
      continue;
    }
    try {
      facts.set(orcid, recordFacts(orcid, await fetchRecord(orcid)));
    } catch (err) {
      // A merged record is never rated as itself; the sweep finds its primary.
      if (err instanceof OrcidDeprecatedError) continue;
      if (err instanceof OrcidHttpError && (err.status === 401 || err.status === 403)) throw err;
      failed++;
      if (failed <= 3) console.warn(`record fetch failed for ${orcid}: ${(err as Error).message}`);
      if (failed > maxFailed)
        throw new Error(
          `${failed} /record fetches failed (> ${maxFailed} of ${ids.length}), stopped early: ORCID unreachable or rate-limited`,
        );
    }
  }

  const rows = bandPeople(
    pairs.flatMap((p) => {
      const f = facts.get(p.orcid);
      if (!f) return [];
      const shared = [...sharedPapers(f.workIds, works.get(key(p.cwid)))].map((pmid): PersonPaper => {
        const row = paperOf.get(pmid);
        return {
          pmid,
          title: row?.articleTitle ?? null,
          year: row?.articleYear ?? null,
          journal: row?.journalTitleVerbose ?? null,
        };
      });
      shared.sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || a.pmid.localeCompare(b.pmid));
      return [{ ...p, shared, line: bestWcmLine(f.orgs, stints.get(key(p.cwid)) ?? []) }];
    }),
    namesakesOf(identity, cwids),
  );
  const settled = settledTies(pairs, rows);
  const tied = new Set(pairs.filter((p) => p.tie).map((p) => `${p.cwid}|${p.orcid}`));
  const bands: Record<string, number> = {};
  for (const r of rows) if (!tied.has(`${r.cwid}|${r.orcid}`)) bands[r.band] = (bands[r.band] ?? 0) + 1;
  console.log(
    `people with no profile: ${rows.length} pairs rated; one person per name ${JSON.stringify(bands)}; ` +
      `${new Set(pairs.filter((p) => p.tie).map((p) => p.orcid)).size} tied records, ${settled.length} settled; ` +
      `${rows.filter((r) => r.detail.heldBack === "rival").length} held back by a rival, ` +
      `${rows.filter((r) => r.detail.heldBack === "namesake").length} by a namesake, ` +
      `${rows.filter((r) => r.detail.heldBack === "initial_only").length} by an initial-only name; ${failed} record-fetch failures`,
  );
  if (opts.dryRun) return rows;

  const now = new Date();
  await db.write.$transaction(
    async (tx) => {
      await tx.personOrcidEvidence.deleteMany({});
      for (const b of chunk(rows, BATCH))
        await tx.personOrcidEvidence.createMany({ data: b.map((r) => ({ ...r, computedAt: now })) });
      await tx.personOrcidCandidate.deleteMany({ where: { source: TIE_SOURCE } });
      const copubs = await tx.menteeCopublication.findMany({
        where: { menteeCwid: { in: settled.map((p) => p.cwid) } },
        select: { menteeCwid: true, count: true },
      });
      await tx.personOrcidCandidate.createMany({
        data: settled.map(({ cwid, orcid, personKind, givenAgrees }) => ({
          cwid,
          orcid,
          personKind,
          givenAgrees,
          source: TIE_SOURCE,
          mentorCopubs: Math.max(
            0,
            ...copubs.filter((c) => key(c.menteeCwid) === key(cwid)).map((c) => c.count),
          ),
          computedAt: now,
        })),
        skipDuplicates: true,
      });
    },
    { timeout: 120_000, maxWait: 10_000 },
  );
  console.log(`person_orcid_evidence replaced: ${rows.length} rows.`);
  return rows;
}
