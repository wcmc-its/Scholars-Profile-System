/**
 * ORCID registry sweep, DOI search step → `orcid_candidate` source `orcid_doi_search`.
 *
 * For active WCM scholars with no iD on file and no candidate from any source: the
 * people whose ORCID record does not name the institution (so the affiliation sweep
 * never returns it) and whose publishers deposited no iD in Crossref. A name search
 * of ORCID returns namesakes, so the registry is searched by the scholar's own
 * papers instead:
 *
 *   1. One expanded-search request per scholar: `digital-object-ids:"<doi>" OR …`
 *      over their most recent DOIS_PER_SCHOLAR DOIs. That field matches a DOI in any
 *      letter case (`doi-self` matches the stored string exactly, and records hold
 *      DOIs in mixed case); what it over-matches is settled in step 3.
 *   2. Hits whose name does not agree with the scholar are dropped unread: the
 *      sweep's own rule (`lastNameKey` + `namesMatch`) AND a full given name in
 *      common (`givenNamesAgree`). Co-authors go here.
 *   3. One `/works` call per remaining hit; the scholar's papers whose DOI the record
 *      lists as its own (`extractWorkIds`: container ids skipped) are counted, as
 *      distinct papers.
 *   4. `decideDoiSearch`: an iD with ≥3 papers, exactly one such iD for the scholar,
 *      the iD not already tied to someone else (on file, or given by email / works /
 *      Crossref this run), and no other scholar winning it or able to win it: a
 *      record that also carries the name and ≥3 papers of another scholar in the
 *      pool (`contestedIds`) goes to nobody, whether or not that scholar was
 *      searched this run. Anything weaker is counted in the log and NOT written: a
 *      name-only or 1-2 paper row would sit in the queue as Weak.
 *
 * A capped number of people is searched per run (ORCID_DOI_SEARCH_MAX, default
 * 1500), least recently searched first (`orcid_doi_searched`), full-time faculty
 * first within a tie. A scholar who holds a row from an earlier run and was not
 * searched this run keeps it; one who was searched keeps it only if it still wins.
 *
 * All of it runs only when ORCID_DOI_SEARCH is exactly "on". Off: no request, no
 * read, and the sweep's delete pass leaves `orcid_doi_search` rows alone. Fail soft:
 * a refusal from ORCID, a run of failed requests, or any error in here logs and
 * skips the step with the previous run's rows kept. It never throws into the sweep.
 * A 4xx that is ORCID's answer about one record or one query is not an outage: the
 * record is skipped, or the scholar keeps their row and goes to the back of the
 * rotation.
 */
import { db } from "../../lib/db";
import { lastNameKey } from "@/lib/last-name-key";
import { namesMatch } from "@/lib/names/name-tokens";
import {
  candidateNames,
  doiKey,
  extractWorkIds,
  fold,
  givenNamesAgree,
  ORCID_SOURCES,
  sharedPapers,
  type SourceRow,
} from "./index";
import { expandedSearchAll, fetchWorks } from "./orcid-api";
import {
  OrcidDeprecatedError,
  OrcidHttpError,
  type ExpandedResult,
  type WorksResponse,
} from "@/lib/orcid/api-types";

export const DOI_SEARCH_SOURCE = "orcid_doi_search";
const BATCH = 500;
/** Papers of the scholar's that the record must list. Same floor as orcid_works. */
export const MIN_DOI_PAPERS = 3;
/** Most recent DOIs put in the query, as CROSSREF_DOIS_PER_SCHOLAR. */
export const DOIS_PER_SCHOLAR = 20;
const DEFAULT_MAX_TARGETS = 1500;
/** Encoded `q` kept under this. pub.orcid.org answered a 60-DOI query (2,567
 *  characters before encoding, so longer than this after) and refused a 200-DOI one
 *  with 414 (anonymous requests, 2026-12-03). 20 DOIs come to about half of it. */
const MAX_QUERY_CHARS = 3000;
/** Hits read per scholar. A consortium paper returns every co-author with an iD. */
const MAX_HITS = 1000;
/** This many scholars failing in a row is an outage: stop and keep the old rows. */
const MAX_CONSECUTIVE_FAILURES = 5;
const FULL_TIME_FACULTY = "full_time_faculty";

export const doiSearchEnabled = (env: Record<string, string | undefined> = process.env): boolean =>
  env.ORCID_DOI_SEARCH === "on";

/** ORCID_DOI_SEARCH_MAX as a positive whole number, else the default. Pure. */
export function doiSearchMax(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.ORCID_DOI_SEARCH_MAX);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_MAX_TARGETS;
}

type NamedScholar = { cwid: string; fullName: string; preferredName: string };
export type DoiSearchScholar = NamedScholar & {
  orcid: string | null;
  status: string;
  deletedAt: Date | null;
  roleCategory: string | null;
};
/** One confirmed-authorship publication that has a DOI. */
export type DoiPaper = { pmid: string; doi: string; year: number };

/** Who the step may search: active, not hidden, no iD on file, not given an iD by
 *  email / works / Crossref this run, and either holding an `orcid_doi_search` row
 *  from an earlier run (so it is rechecked in rotation) or having no candidate at all:
 *  no row from this run's earlier steps and none from another mirror. Pure. */
export function doiSearchPool(
  scholars: DoiSearchScholar[],
  rows: Array<Pick<SourceRow, "cwid" | "source">>,
  otherCandidateCwids: ReadonlySet<string>,
  priorCwids: ReadonlySet<string>,
): DoiSearchScholar[] {
  const settled = new Set(rows.filter((r) => r.source !== "orcid_name").map((r) => r.cwid));
  const any = new Set(rows.map((r) => r.cwid));
  return scholars.filter(
    (s) =>
      !s.deletedAt &&
      s.status === "active" &&
      !s.orcid &&
      !settled.has(s.cwid) &&
      (priorCwids.has(s.cwid) || (!any.has(s.cwid) && !otherCandidateCwids.has(s.cwid))),
  );
}

/** `eligible`: the pool members with ≥3 papers that have a DOI. `targets`: the first
 *  `max` of them, least recently searched first (never searched before anyone), then
 *  full-time faculty, then cwid. Every scholar searched in one run gets the same
 *  timestamp, so within a run's cohort the faculty-first order holds again. Pure. */
export function selectTargets(
  pool: Array<Pick<DoiSearchScholar, "cwid" | "roleCategory">>,
  papers: ReadonlyMap<string, DoiPaper[]>,
  searchedAt: ReadonlyMap<string, Date>,
  max: number,
): { eligible: string[]; targets: string[] } {
  const rank = (s: { roleCategory: string | null }) => (s.roleCategory === FULL_TIME_FACULTY ? 0 : 1);
  const when = (cwid: string) => searchedAt.get(cwid)?.getTime() ?? 0;
  const eligible = pool
    .filter((s) => queryablePapers(papers.get(s.cwid) ?? []) >= MIN_DOI_PAPERS)
    .sort((a, b) => when(a.cwid) - when(b.cwid) || rank(a) - rank(b) || a.cwid.localeCompare(b.cwid));
  return { eligible: eligible.map((s) => s.cwid), targets: eligible.slice(0, max).map((s) => s.cwid) };
}

/** A DOI that can sit inside a quoted Solr phrase as it is. */
const queryable = (doi: string) => /^10\.\S+$/.test(doi) && !/["\\]/.test(doi);

/** Distinct papers with a DOI the search can carry. Pure. */
function queryablePapers(papers: DoiPaper[]): number {
  return new Set(papers.filter((p) => queryable(p.doi.trim().toLowerCase())).map((p) => p.pmid)).size;
}

/** The scholar's most recent DOIS_PER_SCHOLAR DOIs (lowercased, one per paper). Pure. */
export function recentDois(papers: DoiPaper[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of [...papers].sort((a, b) => b.year - a.year || a.pmid.localeCompare(b.pmid))) {
    const doi = p.doi.trim().toLowerCase();
    if (!queryable(doi) || seen.has(doi)) continue;
    seen.add(doi);
    out.push(doi);
    if (out.length === DOIS_PER_SCHOLAR) break;
  }
  return out;
}

/** `digital-object-ids:"a" OR digital-object-ids:"b" …`, stopping before the encoded
 *  query passes MAX_QUERY_CHARS. Null when no DOI can be queried. Pure. */
export function doiQuery(dois: string[]): string | null {
  let q = "";
  for (const doi of dois) {
    if (!queryable(doi)) continue;
    const next = `${q ? `${q} OR ` : ""}digital-object-ids:"${doi}"`;
    if (encodeURIComponent(next).length > MAX_QUERY_CHARS) break;
    q = next;
  }
  return q || null;
}

/** The registry's name rule for one record and one scholar: a record name with the
 *  scholar's surname key that `namesMatch` their full or preferred name, AND a full
 *  given name in common. Pure. */
export function recordNameAgrees(names: string[], s: NamedScholar): boolean {
  const mine = [fold(s.fullName), fold(s.preferredName)];
  const keys = new Set(mine.map(lastNameKey).filter(Boolean));
  return (
    names.some((n) => keys.has(lastNameKey(n)) && mine.some((m) => namesMatch(n, m))) && givenNamesAgree(names, s)
  );
}

/** doi key → the PMID of the scholar's paper that carries it. Pure. */
export function doiIndex(papers: DoiPaper[]): Map<string, string> {
  return new Map(papers.map((p) => [doiKey(p.doi), p.pmid]));
}

/** One search hit for one scholar. `papers` is null when the record's works were not
 *  read (the name did not agree, or the record is deprecated). */
export type DoiHit = {
  orcid: string;
  /** `candidateNames` of the record. */
  names: string[];
  papers: number | null;
  updatedAt: Date | null;
};

export type DoiDropped = {
  /** Hits whose name does not agree with the scholar (co-authors, mostly). */
  name: number;
  /** Name agrees, fewer than MIN_DOI_PAPERS papers. */
  fewPapers: number;
  /** Scholars with two or more qualifying iDs. */
  severalIds: number;
  /** Winning iDs already tied to someone else. */
  taken: number;
  /** Winning iDs that two scholars won, or that another scholar in the pool also
   *  qualifies for; dropped for all of them. */
  sharedId: number;
};

/** cwid → its hits → `orcid_doi_search` rows. A scholar wins an iD when the record's
 *  name agrees and it lists ≥3 of their papers, and it is the ONLY such iD for them
 *  (two = a duplicate record or a namesake co-author: nothing). `carried` are earlier
 *  runs' rows for scholars not searched this run; they stand beside the new winners.
 *  Then an iD in `taken` goes to nobody, and an iD two scholars hold, or one in
 *  `contested` (see `contestedIds`), is dropped for everyone. Pure. */
export function decideDoiSearch(
  hits: ReadonlyMap<string, DoiHit[]>,
  scholars: ReadonlyMap<string, NamedScholar>,
  opts: { taken?: ReadonlySet<string>; carried?: SourceRow[]; contested?: ReadonlySet<string> } = {},
): { rows: SourceRow[]; dropped: DoiDropped } {
  const dropped: DoiDropped = { name: 0, fewPapers: 0, severalIds: 0, taken: 0, sharedId: 0 };
  const winners: SourceRow[] = [...(opts.carried ?? [])];
  for (const [cwid, list] of hits) {
    const s = scholars.get(cwid);
    if (!s) continue;
    const named = list.filter((h) => recordNameAgrees(h.names, s));
    dropped.name += list.length - named.length;
    const strong = named.filter((h) => (h.papers ?? 0) >= MIN_DOI_PAPERS);
    dropped.fewPapers += named.length - strong.length;
    if (strong.length > 1) dropped.severalIds++;
    if (strong.length !== 1) continue;
    const h = strong[0]!;
    winners.push({
      cwid,
      orcid: h.orcid,
      source: DOI_SEARCH_SOURCE,
      articlesAccepted: h.papers!,
      articlesRejected: 0,
      sourceUpdatedAt: h.updatedAt,
    });
  }
  const free = winners.filter((w) => !opts.taken?.has(w.orcid));
  dropped.taken = winners.length - free.length;
  const owners = new Map<string, Set<string>>();
  for (const w of free) owners.set(w.orcid, (owners.get(w.orcid) ?? new Set()).add(w.cwid));
  const rows = free.filter((w) => owners.get(w.orcid)!.size === 1 && !opts.contested?.has(w.orcid));
  dropped.sharedId = free.length - rows.length;
  return { rows, dropped };
}

/** The iDs more than one scholar could win. For each record a searched scholar
 *  qualified on (`claims`: its names, its work ids, that scholar), any OTHER scholar
 *  in `pool` whose name agrees with the record and who has ≥3 papers on it makes the
 *  iD contested. It reads the record already in hand against the whole pool, so the
 *  answer does not depend on which of the two was searched this run: without it, two
 *  namesakes in different cohorts under the per-run cap would each be written the iD
 *  on alternate runs. Pure. */
export function contestedIds(
  claims: Array<{ cwid: string; orcid: string; names: string[]; workIds: Set<string> }>,
  pool: NamedScholar[],
  papers: ReadonlyMap<string, DoiPaper[]>,
): Set<string> {
  const bySurname = new Map<string, NamedScholar[]>();
  for (const s of pool) {
    for (const key of new Set([fold(s.fullName), fold(s.preferredName)].map(lastNameKey).filter(Boolean))) {
      bySurname.set(key, [...(bySurname.get(key) ?? []), s]);
    }
  }
  const out = new Set<string>();
  for (const c of claims) {
    if (out.has(c.orcid)) continue;
    const rivals = new Set(c.names.flatMap((n) => bySurname.get(lastNameKey(n)) ?? []));
    for (const s of rivals) {
      if (s.cwid === c.cwid || !recordNameAgrees(c.names, s)) continue;
      if (sharedPapers(c.workIds, doiIndex(papers.get(s.cwid) ?? [])).size >= MIN_DOI_PAPERS) {
        out.add(c.orcid);
        break;
      }
    }
  }
  return out;
}

/** Everything the step reads and writes, so the tests can stand in for the database. */
export type DoiSearchStore = {
  /** cwids with a candidate row from a mirror other than the registry sweep. */
  loadOtherCandidateCwids(): Promise<Set<string>>;
  /** `orcid_doi_search` rows from earlier runs. */
  loadPriorRows(): Promise<SourceRow[]>;
  /** cwid → confirmed-authorship publications that have a DOI. */
  loadDoiPapers(cwids: string[]): Promise<Map<string, DoiPaper[]>>;
  loadSearchedAt(): Promise<Map<string, Date>>;
  markSearched(cwids: string[], now: Date): Promise<void>;
};
/** The two ORCID calls the step makes. Both go through the client's rate limiter. */
export type DoiSearchApi = {
  search(q: string): Promise<{ numFound: number; results: ExpandedResult[] }>;
  works(orcid: string): Promise<WorksResponse>;
};

const chunk = <T>(xs: T[], n: number): T[][] =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

export const prismaStore: DoiSearchStore = {
  async loadOtherCandidateCwids() {
    const rows = await db.write.orcidCandidate.findMany({
      where: { source: { notIn: [...ORCID_SOURCES] } },
      select: { cwid: true },
      distinct: ["cwid"],
    });
    return new Set(rows.map((r) => r.cwid));
  },

  async loadPriorRows() {
    const rows = await db.write.orcidCandidate.findMany({
      where: { source: DOI_SEARCH_SOURCE },
      select: { cwid: true, orcid: true, articlesAccepted: true, articlesRejected: true, sourceUpdatedAt: true },
    });
    return rows.map((r) => ({ ...r, source: DOI_SEARCH_SOURCE }));
  },

  async loadDoiPapers(cwids) {
    const out = new Map<string, DoiPaper[]>();
    for (const part of chunk(cwids, BATCH)) {
      const rows = await db.write.publicationAuthor.findMany({
        where: { cwid: { in: part }, isConfirmed: true, publication: { doi: { not: null } } },
        select: { cwid: true, publication: { select: { pmid: true, doi: true, year: true } } },
      });
      for (const r of rows) {
        const doi = r.publication.doi?.trim();
        if (!r.cwid || !doi) continue;
        if (!out.has(r.cwid)) out.set(r.cwid, []);
        out.get(r.cwid)!.push({ pmid: r.publication.pmid, doi, year: r.publication.year ?? 0 });
      }
    }
    return out;
  },

  async loadSearchedAt() {
    const rows = await db.write.orcidDoiSearched.findMany({ select: { cwid: true, searchedAt: true } });
    return new Map(rows.map((r) => [r.cwid, r.searchedAt]));
  },

  async markSearched(cwids, now) {
    for (const batch of chunk(cwids, BATCH)) {
      await db.write.$transaction(
        batch.map((cwid) =>
          db.write.orcidDoiSearched.upsert({
            where: { cwid },
            create: { cwid, searchedAt: now },
            update: { searchedAt: now },
          }),
        ),
      );
    }
  },
};

export const orcidApi: DoiSearchApi = {
  search: (q) => expandedSearchAll(q, MAX_HITS),
  works: fetchWorks,
};

export type DoiSearchResult = {
  /** False when the step did not produce a row set: the flag is off, or it was
   *  skipped on an error. The sweep then leaves `orcid_doi_search` rows alone. */
  ran: boolean;
  /** The complete `orcid_doi_search` set for this run (new and carried). */
  rows: SourceRow[];
  /** Scholars to stamp after the mirror is written: those whose search completed,
   *  and those ORCID answered with a 4xx for their query (they keep their row). */
  searched: string[];
};
const SKIPPED: DoiSearchResult = { ran: false, rows: [], searched: [] };

export type DoiSearchInput = {
  scholars: DoiSearchScholar[];
  /** The rows the sweep's earlier steps (email, works, name, Crossref) made this run. */
  rows: SourceRow[];
};

const refused = (err: unknown) => err instanceof OrcidHttpError && (err.status === 401 || err.status === 403);
/** A 4xx that is ORCID's answer about this one record or query (404 unknown iD, 409
 *  deactivated or locked record, 400 / 414 for a query), which the next run would get
 *  again. Not a refusal, a timeout or rate limiting, and never a sign of an outage. */
const answered = (err: unknown) =>
  err instanceof OrcidHttpError &&
  err.status >= 400 &&
  err.status < 500 &&
  ![401, 403, 408, 429].includes(err.status);

/** The whole step. Never throws. Reads nothing and requests nothing unless
 *  ORCID_DOI_SEARCH is exactly "on". Writes nothing itself: the caller mirrors
 *  `rows` with the rest of the sweep, then calls `recordDoiSearched`. */
export async function runDoiSearch(
  input: DoiSearchInput,
  store: DoiSearchStore = prismaStore,
  api: DoiSearchApi = orcidApi,
  env: Record<string, string | undefined> = process.env,
): Promise<DoiSearchResult> {
  if (!doiSearchEnabled(env)) return SKIPPED;
  try {
    const { scholars, rows } = input;
    const byCwid = new Map(scholars.map((s) => [s.cwid, s]));
    const [other, priorAll, searchedAt] = await Promise.all([
      store.loadOtherCandidateCwids(),
      store.loadPriorRows(),
      store.loadSearchedAt(),
    ]);
    const pool = doiSearchPool(scholars, rows, other, new Set(priorAll.map((r) => r.cwid)));
    const papers = await store.loadDoiPapers(pool.map((s) => s.cwid));
    const { eligible, targets } = selectTargets(pool, papers, searchedAt, doiSearchMax(env));

    const hits = new Map<string, DoiHit[]>();
    const searched: string[] = [];
    const done = new Set<string>();
    const claims: Parameters<typeof contestedIds>[0] = [];
    let failed = 0;
    let consecutive = 0;
    let truncated = 0;
    let worksRead = 0;
    let worksUnreadable = 0;
    for (const cwid of targets) {
      const s = byCwid.get(cwid)!;
      const mine = papers.get(cwid) ?? [];
      const q = doiQuery(recentDois(mine));
      if (!q) {
        // Nothing to ask (cannot happen for an eligible scholar unless one DOI alone
        // is over the query cap). Stamped, so they do not hold a place every run.
        searched.push(cwid);
        done.add(cwid);
        continue;
      }
      try {
        const { numFound, results } = await api.search(q);
        if (numFound > results.length) truncated++;
        const index = doiIndex(mine);
        const list: DoiHit[] = [];
        for (const r of results) {
          const names = candidateNames(r);
          const hit: DoiHit = { orcid: r["orcid-id"], names, papers: null, updatedAt: null };
          list.push(hit);
          if (!recordNameAgrees(names, s)) continue;
          try {
            const works = await api.works(hit.orcid);
            worksRead++;
            const workIds = extractWorkIds(works);
            hit.papers = sharedPapers(workIds, index).size;
            const at = works["last-modified-date"]?.value;
            hit.updatedAt = at ? new Date(at) : null;
            if (hit.papers >= MIN_DOI_PAPERS) claims.push({ cwid, orcid: hit.orcid, names, workIds });
          } catch (err) {
            // A deprecated (merged) record has no works of its own, and a 404 / 409 is
            // a record that cannot be read (unknown, deactivated, locked): not this
            // scholar's iD, and not a failed search. The sweep's own /works pass
            // treats them the same way.
            const unreadable = err instanceof OrcidHttpError && (err.status === 404 || err.status === 409);
            if (!(err instanceof OrcidDeprecatedError) && !unreadable) throw err;
            if (unreadable) worksUnreadable++;
          }
        }
        hits.set(cwid, list);
        searched.push(cwid);
        done.add(cwid);
        consecutive = 0;
      } catch (err) {
        if (refused(err)) throw err;
        failed++;
        if (failed <= 3) console.warn(`DOI search failed for one scholar: ${(err as Error).message}`);
        if (answered(err)) {
          // ORCID's answer to this scholar's own request; asking again next run gets
          // it again. Stamped so they go to the back of the rotation instead of
          // holding a place at the front every run, but not `done`: a row they hold
          // is carried. Says nothing about an outage either way.
          searched.push(cwid);
          continue;
        }
        consecutive++;
        if (consecutive >= MAX_CONSECUTIVE_FAILURES) {
          throw new Error(`${consecutive} scholars in a row failed`, { cause: err });
        }
      }
    }

    // Earlier runs' rows for people still eligible whose search did not complete this
    // run (not reached under the cap, or failed). Everyone else's old row lapses.
    const stillEligible = new Set(eligible);
    const carried = priorAll.filter((r) => stillEligible.has(r.cwid) && !done.has(r.cwid));
    // An iD on file for someone, or one the sweep gave by email / works / Crossref
    // this run, is that person's: never hand it out twice.
    const taken = new Set<string>();
    for (const sch of scholars) if (sch.orcid && !sch.deletedAt) taken.add(sch.orcid.toUpperCase());
    for (const r of rows) if (r.source !== "orcid_name") taken.add(r.orcid);
    const contested = contestedIds(claims, pool, papers);
    const { rows: out, dropped } = decideDoiSearch(hits, byCwid, { taken, carried, contested });

    console.log(
      `DOI search: ${pool.length} scholars with no iD and no suggestion, ${eligible.length} with ${MIN_DOI_PAPERS}+ DOIs, ` +
        `${targets.length} searched this run (${failed} failed, ${truncated} over ${MAX_HITS} hits), ${worksRead} records read` +
        (worksUnreadable ? `, ${worksUnreadable} unreadable (404 / 409)` : ""),
    );
    console.log(
      `DOI search: ${out.length} ${DOI_SEARCH_SOURCE} (${carried.length} carried from earlier runs); dropped: ` +
        `${dropped.name} hits by name, ${dropped.fewPapers} with under ${MIN_DOI_PAPERS} papers, ` +
        `${dropped.severalIds} scholars with several iDs, ${dropped.taken} iDs already someone's, ` +
        `${dropped.sharedId} won by or open to two scholars`,
    );
    return { ran: true, rows: out, searched };
  } catch (err) {
    console.warn(
      `DOI search skipped, earlier ${DOI_SEARCH_SOURCE} rows kept: ${(err as Error).message}` +
        (refused(err) ? " (ORCID refused the request)" : ""),
    );
    return SKIPPED;
  }
}

/** Stamps the scholars searched this run, after the mirror is written. A failure here
 *  only means they are searched again next run. Never throws. */
export async function recordDoiSearched(
  result: DoiSearchResult,
  store: DoiSearchStore = prismaStore,
  now: Date = new Date(),
): Promise<void> {
  if (!result.ran || result.searched.length === 0) return;
  try {
    await store.markSearched(result.searched, now);
  } catch (err) {
    console.warn(`DOI search: could not record ${result.searched.length} searched scholars: ${(err as Error).message}`);
  }
}
