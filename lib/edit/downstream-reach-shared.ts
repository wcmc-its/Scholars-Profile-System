/**
 * Report 27's Shared reach tab (spec G3, replacing Connections): pairs of
 * active WCM scholars who have never co-authored, whose papers are cited by
 * the same clinical studies, trials, guidelines or patents. Reads what the
 * citation imports maintain; writes nothing.
 *
 * THE RULE (`foldSharedUnits`, `foldSharedPairs`, `coauthoredPairs` are the
 * whole of it):
 *   - A scholar is in a pair through their papers in scope: every sidebar
 *     filter applies as on the other tabs (years, stage, research area,
 *     author position, citing type, own work, window), and the who-filter's
 *     person type, unit and primary affiliation, and the viewer's own units,
 *     apply to BOTH scholars (Paul, 2026-11-28, to confirm: "both in"). The
 *     Person filter does not narrow who can be a partner: it picks whose
 *     pairs are listed (`sharedAnchors`), else no pair could exist.
 *   - One citing document is one unit as on Citing documents (`UNIT_SQL`):
 *     an article for a clinical study, a `dedup_key` for a trial or an
 *     invention, a level and `dedup_key` for a guideline or policy document.
 *   - A unit counts for a pair when it cites at least one paper in scope by
 *     each scholar, and neither scholar wrote it: a PubMed document on which
 *     they are a confirmed author, or a trial link flagged `ownTrial` (the
 *     only test of who ran a trial; such a trial is left out for the pair
 *     even with own work included). A patent has no such test.
 *   - The shared count is the units of the ticked types other than systematic
 *     reviews. Shared systematic reviews are kept, and shown apart; they never
 *     count, and a pair sharing only reviews is no pair.
 *   - The two share no publication on which both are confirmed authors, in
 *     any position or year (`coauthorsSql`'s rule).
 *
 * Query cost (measured, spec G0 note 2026-11-28, staging, default filters):
 * the link read is about 0.5 s warm and 9 s cold (the known cold cost of the
 * `citing_document` join); the authorships and the co-author read under 1 s;
 * the fold in Node under 0.1 s; about 3 s in all. Wider selections were not
 * measured: the links grow about tenfold at every stage and year. So the tab
 * is not computed above `SHARED_REACH_PAPER_CEILING` papers cited beyond
 * reviews (`sharedReachTooWide`), and says how to narrow it instead.
 *
 * The G0 figures are for the four counted types, and that is what the pairs
 * are found from: the systematic-review links (shown, never counted) are read
 * only after, from the papers of the scholars in pairs (`addSharedReviews`),
 * so a review never makes a pair entry. With no anchor that second read
 * covers everyone in a pair and is unmeasured.
 *
 * Every query here is keyed: the links come from `loadReachLinkRows` (driven
 * from the papers in scope, as the Citing documents view is), then
 * authorships by pmid, then by cwid, in chunks.
 *
 * Server-only (`@/lib/db`).
 */
import type ExcelJS from "exceljs";

import { parsePatentId } from "@/etl/patent-citations/shape";
import { db } from "@/lib/db";
import {
  listedFor,
  loadMatchedAuthors,
  loadNotableRank,
  loadReachCounts,
  loadReachLinkRows,
  reachBeyondTypes,
  reachPhrase,
  REACH_TYPE_LABEL,
  REACH_TYPE_NOUN,
  REACH_TYPE_ORDER,
  REACH_TYPES,
  reachTypeOfLevel,
  tickedTypes,
  withReachDocDetails,
  type ReachCounts,
  type ReachDocRow,
  type ReachLinkRow,
  type ReachParams,
  type ReachType,
} from "@/lib/edit/downstream-reach-report";
import { parseRep } from "@/lib/edit/patent-citations-report";
import { viewerScopeSql } from "@/lib/edit/policy-citations-report";
import { boldRow } from "@/lib/edit/report-xlsx";
import { Prisma } from "@/lib/generated/prisma/client";

/**
 * The tab is computed only while the selection has at most this many papers
 * cited beyond reviews (the first reach group, `sharedReachPapers`). Above it
 * the link read and the pair fold are not run: the tab and the download's
 * sheet say the selection is too wide, and show no pair or count.
 *
 * 10,000 is a starting value, not a tuned one: the default selection (T0 and
 * T1 from 2020) ran in about 3 s on staging (spec G0), and is well under it;
 * every stage and every year (about 111,000 cited papers on staging) is far
 * over it and was not measured. Upgrade path: the same precomputed table the
 * Citing documents ceiling names (`REACH_DOCS_PAPER_CEILING`).
 */
export const SHARED_REACH_PAPER_CEILING = 10_000;
export const sharedReachTooWide = (reachPapers: number): boolean =>
  reachPapers > SHARED_REACH_PAPER_CEILING;
/** What to do about it. The Person filter is not offered: it picks whose
 *  pairs are listed, and does not narrow what is read. */
export const SHARED_NARROW_HINT = "Narrow it by unit, years, stage or research area.";

/** The papers the pair read covers: the first reach group under the params
 *  without the Person filter (who can be a partner). With no Person filter
 *  that is the header's own count (`headline`, `groups.reach`), so nothing is
 *  read; with one, one more counts query (the rollups, about 1 s at the
 *  default scope on staging). */
export async function sharedReachPapers(p: ReachParams, headline: number): Promise<number> {
  if (p.people.length === 0) return headline;
  return listedFor(await loadReachCounts({ ...p, people: [] }), reachBeyondTypes(tickedTypes(p)))
    .length;
}

/** The one line above the list (spec G3): what a pair is. "" when no type
 *  but systematic reviews is ticked: there is then nothing to share. */
export function sharedReachDefinition(types: readonly ReachType[]): string {
  const phrase = reachPhrase(types);
  return phrase
    ? `Pairs of WCM scholars who have never co-authored, whose papers are cited by the same ${phrase}. A document either of them wrote does not count.`
    : "";
}

/** The rule in full: "How these numbers are counted" and the Criteria sheet. */
export const SHARED_REACH_RULE =
  "A pair is two active scholars who share no publication (any author position, any year), each an author of a paper in scope under every filter above. The person type, unit and primary affiliation filters apply to both scholars; the Person filter picks whose pairs are listed. The shared count is the number of citing documents of a checked type other than systematic reviews that cite at least one paper by each of them, counted as on Citing documents (one per clinical article, trial, guideline or policy document, or invention). A document either scholar wrote is not counted for the pair: a PubMed article on which they are a confirmed author, or a registered trial an author of the cited paper is an investigator on (also when the authors' own work is included). Shared systematic reviews are shown but not counted.";

// ---------------------------------------------------------------------------
// The fold
// ---------------------------------------------------------------------------

/** One citing document (a unit, as Citing documents counts it) and, for each
 *  scholar who can be in a pair, their papers in scope it cites. */
export type SharedUnit = {
  /** `level|unit`. */
  key: string;
  type: ReachType;
  level: string;
  /** `DOC_REP_SQL` of the document that stands for the unit, and its facts. */
  rep: string;
  docId: number;
  source: string;
  externalId: string;
  /** Scholar → their cited papers in scope (PMIDs), in link order. */
  papers: Map<string, string[]>;
};

/**
 * The units cited by papers of two or more scholars. `authorsOf`: each
 * paper's scholars who can be in a pair (`loadMatchedAuthors` under the
 * who-filter without the Person filter). `wroteIt`: the confirmed WCM authors
 * of each citing PubMed document, by PMID. A unit's authors are removed from
 * it before any pair is made; a trial link flagged `ownTrial` is skipped.
 */
export function foldSharedUnits(
  links: readonly ReachLinkRow[],
  authorsOf: ReadonlyMap<string, readonly string[]>,
  wroteIt: ReadonlyMap<string, ReadonlySet<string>>,
): SharedUnit[] {
  const units = new Map<string, SharedUnit & { wrote: Set<string> }>();
  for (const l of links) {
    const type = reachTypeOfLevel(l.level);
    if (!type) continue;
    // The trial's investigators include an author of the cited paper: who ran
    // a trial has no other test, so the pair is never credited with it.
    if (l.own && l.level === "trial") continue;
    const key = `${l.level}|${l.unit}`;
    let u = units.get(key);
    if (!u) {
      u = {
        key,
        type,
        level: l.level,
        rep: l.rep,
        docId: l.docId,
        source: l.source,
        externalId: l.externalId,
        papers: new Map(),
        wrote: new Set(),
      };
      units.set(key, u);
    } else if (l.rep < u.rep) {
      Object.assign(u, { rep: l.rep, docId: l.docId, source: l.source, externalId: l.externalId });
    }
    if (l.source === "pubmed") for (const c of wroteIt.get(l.externalId) ?? []) u.wrote.add(c);
    for (const c of authorsOf.get(l.pmid) ?? []) {
      const xs = u.papers.get(c) ?? [];
      if (!xs.includes(l.pmid)) xs.push(l.pmid);
      u.papers.set(c, xs);
    }
  }
  const out: SharedUnit[] = [];
  for (const { wrote, ...u } of units.values()) {
    for (const c of wrote) u.papers.delete(c);
    if (u.papers.size >= 2) out.push(u);
  }
  return out;
}

export const pairKey = (x: string, y: string): string => (x < y ? `${x}|${y}` : `${y}|${x}`);

export type SharedPair = {
  /** `a` is listed first; `pairKey(a, b)` is `key` whichever way round. */
  a: string;
  b: string;
  key: string;
  /** Every unit the two share, systematic reviews included, in no order. */
  units: SharedUnit[];
  /** Units per type. */
  counts: ReachCounts;
  /** Units of the ticked types other than systematic reviews: the count shown. */
  shared: number;
};

const noCounts = (): ReachCounts =>
  Object.fromEntries(REACH_TYPES.map((t) => [t, 0])) as ReachCounts;

/** Every pair that shares at least one counted unit (`shared` ≥ 1), before
 *  the co-author test. `types`: the ticked ones. */
export function foldSharedPairs(
  units: readonly SharedUnit[],
  types: readonly ReachType[],
): Map<string, SharedPair> {
  const pairs = new Map<string, SharedPair>();
  for (const u of units) {
    if (!types.includes(u.type)) continue;
    const cs = [...u.papers.keys()].sort();
    for (let i = 0; i < cs.length; i++) {
      for (let j = i + 1; j < cs.length; j++) {
        const key = `${cs[i]}|${cs[j]}`;
        let x = pairs.get(key);
        if (!x) {
          x = { a: cs[i], b: cs[j], key, units: [], counts: noCounts(), shared: 0 };
          pairs.set(key, x);
        }
        x.units.push(u);
        x.counts[u.type] += 1;
      }
    }
  }
  const counted = reachBeyondTypes(types);
  for (const [key, x] of pairs) {
    x.shared = counted.reduce((n, t) => n + x.counts[t], 0);
    if (x.shared === 0) pairs.delete(key);
  }
  return pairs;
}

/** Which of `candidates` (pair keys) share a publication: both confirmed
 *  authors of one paper. `rows`: every confirmed authorship of the scholars
 *  in the candidates. */
export function coauthoredPairs(
  rows: readonly { pmid: string; cwid: string }[],
  candidates: ReadonlySet<string>,
): Set<string> {
  const byPmid = new Map<string, Set<string>>();
  for (const r of rows) {
    const s = byPmid.get(r.pmid) ?? new Set<string>();
    s.add(r.cwid);
    byPmid.set(r.pmid, s);
  }
  const out = new Set<string>();
  for (const s of byPmid.values()) {
    if (s.size < 2) continue;
    const cs = [...s].sort();
    for (let i = 0; i < cs.length; i++) {
      for (let j = i + 1; j < cs.length; j++) {
        const key = `${cs[i]}|${cs[j]}`;
        if (candidates.has(key)) out.add(key);
      }
    }
  }
  return out;
}

/** Whose pairs the tab lists: the scholar clicked (`focus`), else the Person
 *  filter's people, else everyone (empty). */
export const sharedAnchors = (p: Pick<ReachParams, "focus" | "people">): readonly string[] =>
  p.focus ? [p.focus] : p.people;

// ---------------------------------------------------------------------------
// The loader
// ---------------------------------------------------------------------------

export type SharedPerson = { name: string; orgUnit: string | null };

export type SharedReach = {
  /** Every pair at the threshold (`minShared`) that includes an anchor
   *  (`sharedAnchors`), after the co-author test; `listSharedPairs` orders
   *  and narrows them. */
  pairs: SharedPair[];
  /** Name and org unit of everyone in `pairs`, and of the anchors. */
  people: Map<string, SharedPerson>;
};

const chunks = <T>(xs: readonly T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size));
  return out;
};

/** Confirmed WCM authors of the citing PubMed documents, by PMID. */
async function loadCitingAuthors(pmids: readonly string[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  for (const part of chunks(pmids, 2000)) {
    const raw = await db.read.$queryRaw<{ pmid: string; cwid: string }[]>`
      SELECT pa.pmid AS pmid, pa.cwid AS cwid
        FROM publication_author pa
       WHERE pa.is_confirmed = 1 AND pa.pmid IN (${Prisma.join(part)})`;
    for (const r of raw) out.set(r.pmid, (out.get(r.pmid) ?? new Set()).add(r.cwid));
  }
  return out;
}

/** Every confirmed authorship of these scholars, any position or year: the
 *  co-author test's input (`coauthoredPairs`). */
async function loadAllAuthorships(
  cwids: readonly string[],
): Promise<{ pmid: string; cwid: string }[]> {
  const out: { pmid: string; cwid: string }[] = [];
  for (const part of chunks(cwids, 1000)) {
    const raw = await db.read.$queryRaw<{ pmid: string; cwid: string }[]>`
      SELECT pa.pmid AS pmid, pa.cwid AS cwid
        FROM publication_author pa
       WHERE pa.cwid IN (${Prisma.join(part)}) AND pa.is_confirmed = 1`;
    for (const r of raw) out.push(r);
  }
  return out;
}

/** Name and org unit, under the rule `loadPersonNames` names by: not deleted,
 *  and in the viewer's units. An anchor comes from the URL (`focus`,
 *  `person`), so a scholar the viewer may not see is never named. */
async function loadSharedPeople(
  p: Pick<ReachParams, "scope">,
  cwids: readonly string[],
): Promise<Map<string, SharedPerson>> {
  const out = new Map<string, SharedPerson>();
  for (const part of chunks(cwids, 1000)) {
    const raw = await db.read.$queryRaw<
      { cwid: string; preferred_name: string; primary_department: string | null }[]
    >`
      SELECT s.cwid, s.preferred_name, s.primary_department
        FROM scholar s
       WHERE s.cwid IN (${Prisma.join(part)})
         AND s.deleted_at IS NULL
         ${viewerScopeSql(p)}`;
    for (const r of raw) out.set(r.cwid, { name: r.preferred_name, orgUnit: r.primary_department });
  }
  return out;
}

/** The scholars of `links`' papers who can be in a pair (`who`), and the
 *  confirmed WCM authors of the citing PubMed documents. */
async function loadLinkAuthors(
  who: ReachParams,
  links: readonly ReachLinkRow[],
): Promise<[Map<string, string[]>, Map<string, Set<string>>]> {
  const pmids = [...new Set(links.map((l) => l.pmid))];
  const citing = [
    ...new Set(
      links
        .filter((l) => l.source === "pubmed" && /^\d+$/.test(l.externalId))
        .map((l) => l.externalId),
    ),
  ];
  const [authorParts, wroteIt] = await Promise.all([
    Promise.all(chunks(pmids, 2000).map((part) => loadMatchedAuthors(who, part))),
    loadCitingAuthors(citing),
  ]);
  return [new Map(authorParts.flatMap((m) => [...m])), wroteIt];
}

/**
 * The systematic reviews each pair shares, added to `pairs` in place (their
 * units, `counts.review`; `shared` is unchanged: reviews never count). Read
 * after the pairs are known, and only from the papers in scope of the
 * scholars in them (the Person filter set to those scholars, in chunks), so
 * no review link of anyone in no pair is read and a review makes no pair.
 */
async function addSharedReviews(who: ReachParams, pairs: readonly SharedPair[]): Promise<void> {
  const involved = [...new Set(pairs.flatMap((x) => [x.a, x.b]))];
  const links = (
    await Promise.all(
      chunks(involved, 500).map((part) => loadReachLinkRows({ ...who, people: part }, ["review"])),
    )
  ).flat();
  if (links.length === 0) return;
  const [authorsOf, wroteIt] = await loadLinkAuthors(who, links);
  const inPairs = new Set(involved);
  const units = foldSharedUnits(
    links,
    new Map([...authorsOf].map(([m, cs]) => [m, cs.filter((c) => inPairs.has(c))])),
    wroteIt,
  );
  const byScholar = new Map<string, SharedUnit[]>();
  for (const u of units)
    for (const c of u.papers.keys()) byScholar.set(c, [...(byScholar.get(c) ?? []), u]);
  for (const x of pairs) {
    for (const u of byScholar.get(x.a) ?? []) {
      if (!u.papers.has(x.b)) continue;
      x.units.push(u);
      x.counts.review += 1;
    }
  }
}

/**
 * The pairs for the params (`p.scope` resolved). Not guarded here: the caller
 * checks `sharedReachTooWide` against `sharedReachPapers` first. The guard
 * bounds what the pairs are found from: the links of the counted types
 * (every ticked type but systematic reviews) from the papers cited by them,
 * which are the papers it counts. Shared reviews are then read for the pairs
 * found (`addSharedReviews`). Nothing is read when no type but systematic
 * reviews is ticked.
 */
export async function loadSharedReach(p: ReachParams): Promise<SharedReach> {
  const types = tickedTypes(p);
  const counted = reachBeyondTypes(types);
  if (counted.length === 0) return { pairs: [], people: new Map() };
  // Who can be in a pair: the who-filter without the Person filter.
  const who: ReachParams = { ...p, people: [] };
  const links = await loadReachLinkRows(who, counted);
  const [authorsOf, wroteIt] = await loadLinkAuthors(who, links);
  const all = foldSharedPairs(foldSharedUnits(links, authorsOf, wroteIt), counted);
  const anchors = sharedAnchors(p);
  const candidates = [...all.values()].filter(
    (x) =>
      x.shared >= p.minShared &&
      (anchors.length === 0 || anchors.includes(x.a) || anchors.includes(x.b)),
  );
  const involved = [...new Set(candidates.flatMap((x) => [x.a, x.b]))];
  const co = coauthoredPairs(
    await loadAllAuthorships(involved),
    new Set(candidates.map((x) => x.key)),
  );
  const pairs = candidates.filter((x) => !co.has(x.key));
  if (types.includes("review") && pairs.length > 0) await addSharedReviews(who, pairs);
  // The anchors too: the "Showing …" note names them even with no pair.
  return {
    pairs,
    people: await loadSharedPeople(p, [
      ...new Set([...anchors, ...pairs.flatMap((x) => [x.a, x.b])]),
    ]),
  };
}

/** The type the pairs are sorted by: the Sort by's, else the cited-by
 *  filter's (but systematic reviews, which do not count), else null (most
 *  shared documents). */
export const sharedPairSort = (
  p: Pick<ReachParams, "pairSort" | "cby">,
): Exclude<ReachType, "review"> | null =>
  p.pairSort === "shared" ? null : (p.pairSort ?? (p.cby && p.cby !== "review" ? p.cby : null));

/**
 * The listed pairs, in order: at the threshold, including an anchor (who is
 * then listed first), sharing the cited-by filter's type, matching the search
 * on either name. Most of the sort's type first (`sharedPairSort`), then
 * most shared, then the names. With no anchor, the two of a pair are in name
 * order.
 */
export function listSharedPairs(
  s: SharedReach,
  p: Pick<ReachParams, "focus" | "people" | "minShared" | "cby" | "q" | "pairSort">,
): SharedPair[] {
  const anchors = sharedAnchors(p);
  const name = (c: string) => s.people.get(c)?.name ?? c;
  const needle = p.q.toLowerCase();
  const cby = p.cby;
  const by = sharedPairSort(p);
  return s.pairs
    .filter(
      (x) =>
        x.shared >= p.minShared &&
        (anchors.length === 0 || anchors.includes(x.a) || anchors.includes(x.b)) &&
        (!cby || x.counts[cby] > 0) &&
        (!needle ||
          name(x.a).toLowerCase().includes(needle) ||
          name(x.b).toLowerCase().includes(needle)),
    )
    .map((x) => {
      const swap =
        anchors.length > 0
          ? anchors.includes(x.b) && !anchors.includes(x.a)
          : name(x.b).localeCompare(name(x.a)) < 0;
      return swap ? { ...x, a: x.b, b: x.a } : x;
    })
    .sort(
      (x, y) =>
        (by ? y.counts[by] - x.counts[by] : 0) ||
        y.shared - x.shared ||
        name(x.a).localeCompare(name(y.a)) ||
        name(x.b).localeCompare(name(y.b)) ||
        x.key.localeCompare(y.key),
    );
}

// ---------------------------------------------------------------------------
// One page's rows
// ---------------------------------------------------------------------------

/** One shared document as a row lists it: its facts, and the papers it cites
 *  by each of the two (`a`, `b` as the pair is listed). */
export type SharedDoc = ReachDocRow & { key: string; aPapers: string[]; bPapers: string[] };

export type SharedPairRow = {
  pair: SharedPair;
  /** Per type, in `REACH_TYPE_ORDER`, the ticked types with a shared unit
   *  (systematic reviews last, and not counted). Each list's length is its
   *  chip's count. */
  groups: { type: ReachType; docs: SharedDoc[] }[];
  /** The example document (spec C's pick): of the cited-by filter's type, or
   *  of the counted types, by `REACH_TYPE_ORDER` then the within-type rule. */
  example: SharedDoc | null;
};

/** The rows of one page: each shared document's facts, the example pick,
 *  and the titles of the papers they cite. Three keyed reads for the page. */
export async function loadSharedPage(
  pairs: readonly SharedPair[],
  p: Pick<ReachParams, "ctypes" | "cby">,
): Promise<{ rows: SharedPairRow[]; titles: Map<string, string> }> {
  const types = tickedTypes(p);
  const units = new Map(pairs.flatMap((x) => x.units.map((u) => [u.key, u] as const)));
  const pick = p.cby ? [p.cby] : reachBeyondTypes(types);
  const [details, ranks] = await Promise.all([
    withReachDocDetails(
      [...units.values()].map((u) => {
        const rep = parseRep(u.rep);
        return {
          docId: u.docId,
          level: u.level,
          // `key` is `level|unit` (`foldSharedUnits`).
          unit: u.key.slice(u.level.length + 1),
          type: u.type,
          year: rep.year,
          application: rep.application,
          papers: 0,
        };
      }),
    ),
    loadNotableRank([...units.values()].filter((u) => pick.includes(u.type)).map((u) => u.docId)),
  ]);
  const byId = new Map(details.map((d) => [d.docId, d]));
  const pmids = new Set<string>();
  const rows = pairs.map((x) => {
    const doc = (u: SharedUnit): SharedDoc => {
      const aPapers = u.papers.get(x.a) ?? [];
      const bPapers = u.papers.get(x.b) ?? [];
      for (const m of [...aPapers, ...bPapers]) pmids.add(m);
      return { ...byId.get(u.docId)!, key: u.key, aPapers, bPapers };
    };
    const groups = REACH_TYPE_ORDER.filter((t) => types.includes(t) && x.counts[t] > 0).map(
      (t) => ({
        type: t,
        docs: x.units
          .filter((u) => u.type === t)
          .sort(
            (u, v) =>
              (ranks.get(u.docId) ?? 0) - (ranks.get(v.docId) ?? 0) || u.rep.localeCompare(v.rep),
          )
          .map(doc),
      }),
    );
    const best = x.units
      .filter((u) => pick.includes(u.type) && ranks.has(u.docId))
      .sort((u, v) => ranks.get(u.docId)! - ranks.get(v.docId)!)[0];
    return {
      pair: x,
      groups,
      example: best
        ? (groups.flatMap((g) => g.docs).find((d) => d.key === best.key) ?? null)
        : null,
    };
  });
  const titles = new Map<string, string>();
  if (pmids.size > 0) {
    const raw = await db.read.$queryRaw<{ pmid: string; title: string }[]>`
      SELECT p.pmid, p.title FROM publication p WHERE p.pmid IN (${Prisma.join([...pmids])})`;
    for (const r of raw) titles.set(r.pmid, r.title);
  }
  return { rows, titles };
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

/** A shared document's identifier in the sheet: "PMID 123", an NCT number,
 *  a Bookshelf id, or the patent number. */
export function sharedDocIdentifier(u: Pick<SharedUnit, "source" | "externalId">): string {
  if (u.source === "pubmed") return `PMID ${u.externalId}`;
  if (u.source === "ros") return parsePatentId(u.externalId)?.display ?? u.externalId.toUpperCase();
  return u.externalId;
}

/** What the sheet and its Criteria row say when the tab was not computed. */
export const sharedTooWideNote = (reachPapers: number): string =>
  `Not listed: this selection is too wide to find shared reach. It covers ${reachPapers.toLocaleString()} papers cited beyond systematic reviews, and pairs are found for at most ${SHARED_REACH_PAPER_CEILING.toLocaleString()}. ${SHARED_NARROW_HINT}`;

/**
 * The Shared reach sheet and its Criteria rows, for `buildReachWorkbook`'s
 * `extra`: every listed pair (`listSharedPairs`), one row each. A list of
 * scholars is a scholar export: this sheet takes the Connections sheet's place
 * under the same named exception to the 50-scholar cap (`SCHOLAR_EXPORT_CAP`,
 * `lib/api/export-scholars.ts`, unchanged) as the People sheet of report 27's
 * download route (plan decisions 3 and 9). Names and CWIDs only, no contact
 * details. `withheld`: the cited-beyond-reviews papers of a selection too wide
 * to compute (`sharedReachTooWide`); the sheet then carries a note only.
 */
export function sharedReachSheet(
  p: Pick<ReachParams, "ctypes" | "minShared" | "focus" | "people" | "cby" | "pairSort">,
  data: { pairs: SharedPair[]; people: ReadonlyMap<string, SharedPerson> } | { withheld: number },
): { addSheet: (wb: ExcelJS.Workbook) => void; criteria: [string, string][] } {
  const types = tickedTypes(p);
  const counted = REACH_TYPE_ORDER.filter((t) => t !== "review" && types.includes(t));
  const reviews = types.includes("review");
  const name = (c: string) => ("people" in data ? data.people.get(c)?.name : undefined) ?? c;
  const anchors = sharedAnchors(p);
  const showing = [
    `at least ${p.minShared} shared ${p.minShared === 1 ? "document" : "documents"}`,
    anchors.length > 0 ? `pairs with ${anchors.map(name).join(" or ")}` : null,
    p.cby ? `pairs sharing ${REACH_TYPE_NOUN[p.cby][1]}` : null,
    sharedPairSort(p) ? `most shared ${REACH_TYPE_NOUN[sharedPairSort(p)!][1]} first` : null,
  ].filter(Boolean);
  return {
    addSheet: (wb) => {
      const ws = wb.addWorksheet("Shared reach");
      const header = [
        "Scholar A",
        "CWID A",
        "Scholar B",
        "CWID B",
        "Shared documents",
        ...counted.map((t) => REACH_TYPE_LABEL[t]),
        ...(reviews ? ["Also shared systematic reviews (not counted)"] : []),
        "Shared document identifiers",
      ];
      ws.addRow(header);
      boldRow(ws, 1);
      ws.views = [{ state: "frozen", ySplit: 1 }];
      for (const [i, w] of [
        28,
        10,
        28,
        10,
        12,
        ...counted.map(() => 14),
        ...(reviews ? [16] : []),
        60,
      ].entries())
        ws.getColumn(i + 1).width = w;
      if ("withheld" in data) {
        ws.addRow([sharedTooWideNote(data.withheld)]);
        return;
      }
      for (const x of data.pairs) {
        const ids = counted.flatMap((t) =>
          x.units
            .filter((u) => u.type === t)
            .sort((u, v) => u.rep.localeCompare(v.rep))
            .map(sharedDocIdentifier),
        );
        ws.addRow([
          name(x.a),
          x.a,
          name(x.b),
          x.b,
          x.shared,
          ...counted.map((t) => x.counts[t]),
          ...(reviews ? [x.counts.review] : []),
          ids.join("; "),
        ]);
      }
    },
    criteria: [
      ["Shared reach rule", SHARED_REACH_RULE],
      ["Shared reach showing", showing.join("; ")],
      [
        "Shared reach sheet",
        "withheld" in data
          ? sharedTooWideNote(data.withheld)
          : `Lists all ${data.pairs.length.toLocaleString()} pairs, one row each, with names and CWIDs and no contact details. Shared documents is the count shown on the page; the identifiers are those documents. Like the People sheet, this sheet is exempt from the 50-person limit on scholar exports (it takes the place of the Connections sheet, decided 2026-11-28).`,
      ],
    ],
  };
}
