/**
 * Database steps shared by the policy-citations ETL (index.ts) and the one-off
 * backfill (reclassify.ts, `reclassify` below): the PubMed type harvest,
 * applying `reclassifyStored` changes, and the publication rollups. No
 * top-level side effects, so either can import it without running the other.
 */
import { db } from "@/lib/db";
import { Prisma } from "@/lib/generated/prisma/client";
import { POLICY_LEVELS } from "@/lib/citations/policy-rollup";
import { CLINICAL_COUNT_SQL, CLINICAL_LEVEL } from "../clinical-citations/shape";
import { harvestPmids } from "./ncbi";
import {
  authorityBodies,
  CITING_RULES,
  excludedClinical,
  reclassifyStored,
  TYPE_TERMS,
  typesOf,
  type Reclassified,
  type StoredDoc,
  type TypeSets,
} from "./shape";

const BATCH = 2000;

function chunks<T>(a: ReadonlyArray<T>, n: number): T[][] {
  const o: T[][] = [];
  for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n));
  return o;
}

/** Every PubMed ID typed as a guideline, a consensus statement, or a systematic review. */
export async function harvestTypeSets(): Promise<TypeSets> {
  const from = new Date(Date.UTC(1900, 0, 1));
  const to = new Date(Date.UTC(new Date().getUTCFullYear() + 1, 11, 31));
  return {
    guideline: await harvestPmids(TYPE_TERMS.guideline, from, to),
    consensus: await harvestPmids(TYPE_TERMS.consensus, from, to),
    review: await harvestPmids(TYPE_TERMS.review, from, to),
  };
}

/** The rows of one source stored at a ranked level. */
export function storedRanked(source: "pubmed" | "bookshelf"): Promise<StoredDoc[]> {
  return db.write.citingDocument.findMany({
    where: { source, level: { in: [...POLICY_LEVELS] } },
    select: {
      id: true,
      source: true,
      externalId: true,
      title: true,
      level: true,
      issuingBody: true,
    },
  });
}

/** Rows read per query from the clinical articles (some 445,000, with their titles). */
const CLINICAL_PAGE = 20_000;

/** The `clinical` rows (etl:clinical-citations) that `excludedClinical` removes. Reads only. */
async function excludedClinicalRows(sets: TypeSets): Promise<{ stored: number; excluded: Reclassified[] }> {
  const excluded: Reclassified[] = [];
  let stored = 0;
  for (let after = 0; ; ) {
    const page = await db.write.citingDocument.findMany({
      where: { source: "pubmed", level: CLINICAL_LEVEL, id: { gt: after } },
      select: { id: true, source: true, externalId: true, title: true, level: true, issuingBody: true },
      orderBy: { id: "asc" },
      take: CLINICAL_PAGE,
    });
    stored += page.length;
    for (const d of page) {
      const c = excludedClinical(d, typesOf(Number(d.externalId), sets));
      if (c) excluded.push(c);
    }
    if (page.length < CLINICAL_PAGE) return { stored, excluded };
    after = page[page.length - 1].id;
  }
}

/**
 * Write `reclassifyStored` changes: retype each row, or remove a row the rules
 * exclude together with its links. Only `publication_citing_document`
 * references `citing_document` (FK, ON DELETE CASCADE); no curated table does,
 * so a removed document takes nothing else with it. The links are deleted
 * explicitly anyway, then a document only once none is left. A row moved off
 * `authority` loses its issuing body (see `bookshelfDoc`). Rollups are the
 * caller's: run `rollup()` after. `excludedClinical` removals go through here
 * the same way. Only the backfill calls this (`reclassify`):
 * the weekly ETL never removes or retypes a stored row by a rule, apart from
 * deleting National Academies meeting records (`pruneMeetingRecords`, index.ts).
 */
export async function applyReclassified(
  changes: readonly Reclassified[],
): Promise<{ retyped: number; removed: number; linksRemoved: number }> {
  const removed = changes.filter((c) => c.to === null).map((c) => c.id);
  let retyped = 0;
  const byLevel = new Map<string, number[]>();
  for (const c of changes) if (c.to) byLevel.set(c.to, [...(byLevel.get(c.to) ?? []), c.id]);
  for (const [level, ids] of byLevel) {
    for (const batch of chunks(ids, BATCH)) {
      retyped += (
        await db.write.citingDocument.updateMany({
          where: { id: { in: batch } },
          data: level === "authority" ? { level } : { level, issuingBody: null },
        })
      ).count;
    }
  }
  let linksRemoved = 0;
  let docsRemoved = 0;
  for (const batch of chunks(removed, BATCH)) {
    const [links, docs] = await db.write.$transaction([
      db.write.publicationCitingDocument.deleteMany({ where: { citingDocumentId: { in: batch } } }),
      db.write.citingDocument.deleteMany({
        where: { id: { in: batch }, publications: { none: {} } },
      }),
    ]);
    linksRemoved += links.count;
    docsRemoved += docs.count;
  }
  return { retyped, removed: docsRemoved, linksRemoved };
}

/** Step 4 of the ETL: recompute the rollup columns from the link tables. */
export async function rollup(): Promise<void> {
  // Only rows whose counts changed are written. `<=>` is the NULL-safe equal:
  // the newest citing year is NULL for a paper nothing cites. A trial is not a
  // ranked level: it has its own count, and its year never reaches
  // `latest_citing_year`, which report 24 sorts on. Own trials are not counted.
  // Nor is a patent: `patent_family_count` is distinct inventions, since a patent
  // document's dedup key is its family (etl/patent-citations, which loads them
  // and keeps this one column current between weekly runs). Nor is a clinical
  // article: `clinical_cite_count` is the same expression etl/clinical-citations
  // writes, recomputed here because pass 1 can move a clinical row up a level.
  const counts = await db.write.$executeRaw`
    UPDATE publication p
      LEFT JOIN (
        SELECT l.pmid,
               COUNT(DISTINCT CASE WHEN d.level = 'authority' THEN d.dedup_key END) AS a,
               COUNT(DISTINCT CASE WHEN d.level = 'guideline' THEN d.dedup_key END) AS g,
               COUNT(DISTINCT CASE WHEN d.level = 'consensus' THEN d.dedup_key END) AS c,
               COUNT(DISTINCT CASE WHEN d.level = 'review' THEN d.dedup_key END) AS r,
               COUNT(DISTINCT CASE WHEN d.level = 'trial'
                     AND COALESCE(JSON_CONTAINS(l.evidence, 'true', '$.ownTrial'), 0) = 0 THEN d.dedup_key END) AS t,
               COUNT(DISTINCT CASE WHEN d.level = 'patent' THEN d.dedup_key END) AS pf,
               ${CLINICAL_COUNT_SQL} AS cc,
               MAX(CASE WHEN d.level IN ('authority', 'guideline', 'consensus', 'review') THEN d.year END) AS y
          FROM publication_citing_document l
          JOIN citing_document d ON d.id = l.citing_document_id
         GROUP BY l.pmid
      ) x ON x.pmid = p.pmid
       SET p.authority_count = COALESCE(x.a, 0), p.guideline_count = COALESCE(x.g, 0),
           p.consensus_count = COALESCE(x.c, 0), p.review_count = COALESCE(x.r, 0),
           p.latest_citing_year = x.y, p.trial_count = COALESCE(x.t, 0),
           p.patent_family_count = COALESCE(x.pf, 0), p.clinical_cite_count = COALESCE(x.cc, 0)
     WHERE p.authority_count <> COALESCE(x.a, 0) OR p.guideline_count <> COALESCE(x.g, 0)
        OR p.consensus_count <> COALESCE(x.c, 0) OR p.review_count <> COALESCE(x.r, 0)
        OR NOT (p.latest_citing_year <=> x.y) OR p.trial_count <> COALESCE(x.t, 0)
        OR p.patent_family_count <> COALESCE(x.pf, 0) OR p.clinical_cite_count <> COALESCE(x.cc, 0)`;

  const authority = await db.write.publicationCitingDocument.findMany({
    where: { citingDocument: { level: "authority" } },
    select: { pmid: true, citingDocument: { select: { issuingBody: true, dedupKey: true } } },
  });
  const byPmid = new Map<string, Map<string, string>>(); // pmid -> dedupKey -> body
  for (const a of authority) {
    const m = byPmid.get(a.pmid) ?? new Map<string, string>();
    m.set(a.citingDocument.dedupKey, a.citingDocument.issuingBody ?? "");
    byPmid.set(a.pmid, m);
  }
  const current = new Map(
    (
      await db.write.publication.findMany({
        where: {
          OR: [{ pmid: { in: [...byPmid.keys()] } }, { authorityBodies: { not: Prisma.DbNull } }],
        },
        select: { pmid: true, authorityBodies: true },
      })
    ).map((p) => [p.pmid, JSON.stringify(p.authorityBodies)]),
  );
  let bodies = 0;
  for (const [pmid, was] of current) {
    const now = byPmid.has(pmid) ? authorityBodies([...byPmid.get(pmid)!.values()]) : null;
    if (JSON.stringify(now) === was) continue;
    await db.write.publication.updateMany({
      where: { pmid },
      data: { authorityBodies: now ?? Prisma.DbNull },
    });
    bodies++;
  }
  console.log(
    `Rollup: ${counts} publications' counts and ${bodies} publications' authority bodies updated.`,
  );
}

/**
 * The backfill: every stored PubMed and Bookshelf row at a ranked level put
 * through `reclassifyStored`. Dry run unless `apply`: it then reads only (the
 * PubMed type harvest from NCBI and SELECTs), prints the count per rule with
 * the links and papers each reaches and a sample of titles, and writes
 * nothing. With `apply` it writes the changes and recomputes the rollups.
 *
 * It also removes the `clinical` rows (etl:clinical-citations) the same rules
 * leave out (`excludedClinical`: typed at a ranked level, titled as a
 * workshop's proceedings or a reporting guideline), reported on
 * lines of their own ("== clinical workshop", "== clinical reporting") and
 * counted in the totals. The clinical import stores none of these from now on
 * (`clinicalDoc`), so once removed they stay out. The rollup recomputes
 * `clinical_cite_count` with the rest.
 *
 * National Academies meeting records (rule "meeting-record") are not the
 * backfill's: every ETL run deletes them (`pruneMeetingRecords`, index.ts).
 * They are counted on a line of their own, outside the totals, and never
 * written here, so the two never count or delete the same row twice.
 */
export async function reclassify(opts: {
  apply: boolean;
  sample: number;
  log?: (line: string) => void;
}): Promise<{ changes: Reclassified[]; pruned: Reclassified[]; clinical: Reclassified[] }> {
  const log = opts.log ?? ((line: string) => console.log(line));
  const sets = await harvestTypeSets();
  log(
    `PubMed sets: ${sets.guideline.size} guidelines, ${sets.consensus.size} consensus statements, ` +
      `${sets.review.size} systematic reviews.`,
  );
  const changes: Reclassified[] = [];
  const pruned: Reclassified[] = [];
  for (const source of ["pubmed", "bookshelf"] as const) {
    const stored = await storedRanked(source);
    let n = 0;
    for (const d of stored) {
      const c = reclassifyStored(d, source === "pubmed" ? typesOf(Number(d.externalId), sets) : undefined);
      if (c?.rule === "meeting-record") pruned.push(c);
      else if (c) {
        changes.push(c);
        n++;
      }
    }
    log(`${source}: ${stored.length} documents at a ranked level, ${n} to change.`);
  }
  const { stored: clinicalStored, excluded: clinical } = await excludedClinicalRows(sets);
  log(`clinical: ${clinicalStored} clinical articles stored, ${clinical.length} to remove.`);

  if (pruned.length > 0) {
    const { links, papers } = await reach(pruned.map((c) => c.id));
    log(
      `\n(not this script's) meeting-record: ${pruned.length} National Academies meeting records, ` +
        `${links} links, ${papers.size} papers, still stored; the next policy-citations ETL run prunes them.`,
    );
  }

  const allPapers = new Set<string>();
  for (const rule of CITING_RULES.filter((r) => r !== "meeting-record")) {
    const of = changes.filter((c) => c.rule === rule);
    const moves = new Map<string, number>();
    for (const c of of) {
      const move = `${c.from} -> ${c.to ?? "removed"}`;
      moves.set(move, (moves.get(move) ?? 0) + 1);
    }
    const { links, papers } = await reach(of.map((c) => c.id));
    for (const p of papers) allPapers.add(p);
    log(`\n== ${rule}: ${of.length} documents, ${links} links, ${papers.size} papers`);
    // A sample of titles for each move, so a small source's are not crowded out.
    for (const [move, n] of [...moves].sort((a, b) => b[1] - a[1])) {
      log(`   ${move}: ${n}`);
      for (const c of of.filter((c) => `${c.from} -> ${c.to ?? "removed"}` === move).slice(0, opts.sample)) {
        log(`     - [${c.externalId}] ${c.title.slice(0, 160)}`);
      }
    }
  }
  for (const rule of ["workshop", "reporting"] as const) {
    const of = clinical.filter((c) => c.rule === rule);
    const { links, papers } = await reach(of.map((c) => c.id));
    for (const p of papers) allPapers.add(p);
    log(`\n== clinical ${rule}: ${of.length} documents, ${links} links, ${papers.size} papers`);
    if (of.length > 0) log(`   clinical -> removed: ${of.length}`);
    for (const c of of.slice(0, opts.sample)) log(`     - [${c.externalId}] ${c.title.slice(0, 160)}`);
  }
  log(`\n${changes.length + clinical.length} documents to change; ${allPapers.size} papers' rollups can move.`);

  if (!opts.apply) {
    log("Dry run: nothing written. Re-run with --apply to write.");
    return { changes, pruned, clinical };
  }
  const r = await applyReclassified([...changes, ...clinical]);
  log(`Applied: ${r.retyped} retyped, ${r.removed} removed with ${r.linksRemoved} links.`);
  await rollup();
  return { changes, pruned, clinical };
}

/** Links and distinct papers per citing document id (read only). */
async function reach(ids: number[]): Promise<{ links: number; papers: Set<string> }> {
  const papers = new Set<string>();
  let links = 0;
  for (const batch of chunks(ids, BATCH)) {
    const rows = await db.write.publicationCitingDocument.findMany({
      where: { citingDocumentId: { in: batch } },
      select: { pmid: true },
    });
    links += rows.length;
    for (const r of rows) papers.add(r.pmid);
  }
  return { links, papers };
}
