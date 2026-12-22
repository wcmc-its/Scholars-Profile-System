/**
 * RePORTER ETL — two steps:
 *
 *   1. Populate grant.{applId, abstract, phrText, keywords} straight from NIH
 *      RePORTER's /projects/search, keyed by core project number
 *      (idempotent; only writes diffs).
 *
 *   2. Materialize grant_publication from NIH RePORTER's
 *      /publications/search (same key) plus PubMed's grant tags, so the
 *      Funding API can serve pub counts and the expanded pub list per grant
 *      without a runtime cross-DB query. Scoped to (grant, pmid) pairs where
 *      both the grant and the pmid exist in our database. Rules:
 *      ./publication-links.ts.
 *
 * Source of truth chain:
 *   step 1: NIH RePORTER /projects/search → grant.{applId, abstract, keywords}
 *   step 2: NIH RePORTER /publications/search → grant_publication
 *           PubMed grant tags → reciterdb.grant_provenance → grant_publication
 *
 * #2182 — step 1 read `reciterdb.grant_reporter_project` until 2026-08-04.
 * That mirror is scoped to WCM-as-prime-org (one distinct `org_name`), and an
 * incoming subaward's core project number belongs to the PRIME institution,
 * so no subaward could ever match: enrichment on subaward grants measured 0
 * of 19, and 50 of 66 grants sampled across four investigators carried no
 * topical signal at all. Since those fields are the ONLY topical signal a
 * grant has, such grants render on a profile but are invisible to every
 * disease-filtered view. Fetching by `project_nums` applies no org filter.
 *
 * Step 2 took its RePORTER side from reciterdb.grant_provenance until
 * 2026-12: same mirror, same gap, so papers on awards held at another
 * institution showed "Lower confidence" although RePORTER lists them. Only the
 * PubMed tags still come from reciterdb; SPS has no other copy.
 *
 * Why this lives here and not in etl/reciter: that pipeline rebuilds
 * publications/authorships from scratch each run. This one operates on
 * Grants (a different cwid-keyed surface) and uses the RePORTER-side
 * tables that retrieveReporter.py owns. Coupling them means a Reciter ETL
 * failure won't block grant abstract updates.
 *
 * Matching key: NIH RePORTER's `core_project_num` (e.g. "R01DK127777"),
 * reconstructed from grant.awardNumber by lib/award-number's
 * coreProjectNum() helper. For grant.applId we pick MAX(appl_id) per core
 * (most recent FY's award).
 *
 * Usage: `npm run etl:reporter`
 */
import { db, disconnect } from "../../lib/db";
import { repairEncodingOrNull } from "@/lib/text/repair-encoding";
import { reporterAbstractIsAnotherProjects } from "@/lib/grant-abstract-match";
import { Prisma } from "@/lib/generated/prisma/client";
import { closeReciterPool, withReciterConnection } from "@/lib/sources/reciterdb";
import {
  fetchProjectEnrichmentByCoreProjectNums,
  fetchPublicationsByCoreProjectNums,
} from "../nih-profile/fetcher";
import { coreProjectNum } from "@/lib/award-number";
import { parseReporterTerms } from "@/lib/reporter-terms";
import { resolveGrantKeywords } from "./mesh";
import { buildGrantPublicationRows, type LinkGrant, type PubmedLink } from "./publication-links";
import { withEtlRun } from "@/lib/etl-run";
import { assertSourceVolume } from "../../lib/etl-guard";

const UPDATE_BATCH = 200;

function chunks<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

async function step1_GrantAbstracts() {
  console.log("\n=== Step 1: Grant abstracts + applId ===");

  console.log("Loading WCM grants from Postgres...");
  const grants = await db.write.grant.findMany({
    where: { awardNumber: { not: null } },
    select: {
      id: true,
      awardNumber: true,
      title: true,
      source: true,
      applId: true,
      abstract: true,
      abstractSource: true,
      phrText: true,
      keywords: true,
    },
  });
  console.log(`${grants.length} grants with non-null awardNumber.`);

  // #2182 — fetch only the cores we actually hold, straight from RePORTER.
  // Was a full load of `reciterdb.grant_reporter_project`; that mirror is
  // scoped to WCM-as-prime-org, so no incoming subaward could ever match it
  // (0 of 19 enriched when measured). `/projects/search` by `project_nums`
  // applies no org filter.
  const cores = [
    ...new Set(
      grants
        .map((g) => coreProjectNum(g.awardNumber))
        .filter((c): c is string => c !== null),
    ),
  ];
  console.log(
    `Fetching RePORTER enrichment for ${cores.length} distinct core project numbers...`,
  );
  const reporterByCoreProject =
    await fetchProjectEnrichmentByCoreProjectNums(cores);
  console.log(
    `RePORTER returned ${reporterByCoreProject.size} of ${cores.length} cores.`,
  );

  let matched = 0;
  const toUpdate: Array<{
    id: string;
    applId: number | null;
    abstract: string | null;
    phrText: string | null;
    keywords: string[] | null;
  }> = [];
  let unparsable = 0;
  let unmatched = 0;
  let titleMismatch = 0;

  for (const g of grants) {
    const core = coreProjectNum(g.awardNumber);
    if (!core) {
      unparsable++;
      continue;
    }
    const r = reporterByCoreProject.get(core);
    if (!r) {
      unmatched++;
      continue;
    }
    // #3071 — an InfoEd row with the wrong award number matches ANOTHER
    // project, and would carry its abstract, terms and RePORTER link. When the
    // fetched abstract shares (almost) no content words with the InfoEd title
    // (the same lenient check #3083 applies to area scoring), treat the row as
    // unmatched and clear anything a previous run wrote from that project.
    // InfoEd only: a RePORTER-sourced row's title comes from the project itself.
    const reporterAbstract = repairEncodingOrNull(r.abstractText);
    if (reporterAbstractIsAnotherProjects(g, reporterAbstract)) {
      titleMismatch++;
      // Never clear an abstract another source (NSF, PCORI, ...) wrote.
      const ours = g.abstractSource === null || g.abstractSource === "reporter";
      if (ours && (g.applId !== null || g.abstract !== null || g.phrText !== null || g.keywords !== null)) {
        toUpdate.push({ id: g.id, applId: null, abstract: null, phrText: null, keywords: null });
      }
      continue;
    }
    matched++;
    const keywords = parseReporterTerms(r.prefTerms, r.projectTerms);
    // Only update when something actually changed — avoids churning
    // abstractFetchedAt / keywordsFetchedAt on no-op runs. `keywords` is an
    // array; compare by canonical JSON since parseReporterTerms is deterministic.
    const keywordsChanged =
      JSON.stringify(g.keywords ?? null) !== JSON.stringify(keywords);
    // Never replace a real abstract with an upstream NULL: RePORTER returns
    // no abstract on some awards it has otherwise published (and the mirror
    // this replaced had the same hole). applId/keywords still update normally.
    const abstract = reporterAbstract ?? g.abstract;
    // Same rule for the PHR statement (read by the NCI Table 2A import).
    const phrText = repairEncodingOrNull(r.phrText) ?? g.phrText;
    if (
      g.applId !== r.applId ||
      g.abstract !== abstract ||
      g.phrText !== phrText ||
      keywordsChanged
    ) {
      toUpdate.push({
        id: g.id,
        applId: r.applId,
        abstract,
        phrText,
        keywords,
      });
    }
  }

  console.log(
    `Matched ${matched} grants to RePORTER projects ` +
    `(${unparsable} unparsable awardNumber, ${unmatched} parsable but no RePORTER match, ` +
    `${titleMismatch} InfoEd rows whose title does not match the RePORTER abstract). ` +
    `${toUpdate.length} need update.`
  );

  if (toUpdate.length === 0) {
    console.log("Nothing to write.");
    return;
  }

  console.log(`Updating ${toUpdate.length} grant rows...`);
  const fetchedAt = new Date();
  let updated = 0;
  for (const batch of chunks(toUpdate, UPDATE_BATCH)) {
    await db.write.$transaction(
      batch.map((u) =>
        db.write.grant.update({
          where: { id: u.id },
          data: {
            applId: u.applId,
            abstract: u.abstract,
            abstractFetchedAt: fetchedAt,
            abstractSource: u.abstract == null ? null : "reporter",
            phrText: u.phrText,
            keywords: u.keywords ?? Prisma.DbNull,
            keywordsSource: u.keywords == null ? null : "reporter",
            keywordsFetchedAt: fetchedAt,
          },
        })
      )
    );
    updated += batch.length;
    if (updated % (UPDATE_BATCH * 5) === 0) {
      console.log(`  ...${updated}/${toUpdate.length}`);
    }
  }
  console.log(`Updated ${updated} grant rows.`);
}

/** Core project number → PMIDs RePORTER lists under it, with no org filter. */
async function loadReporterLinks(
  grants: LinkGrant[],
  cores: string[],
  authored: ReadonlyMap<string, ReadonlySet<string>>,
): Promise<Map<string, Set<string>>> {
  console.log(`Fetching RePORTER publications for ${cores.length} core project numbers...`);
  const overCap = new Set<string>();
  const links = await fetchPublicationsByCoreProjectNums(cores, undefined, overCap);
  // Center grants list more papers than RePORTER will page through. Ask again
  // for only the papers their WCM holders wrote, which is all the bridge uses.
  for (const core of overCap) {
    const pmids = new Set<number>();
    for (const g of grants) {
      if (g.core === core) for (const p of authored.get(g.cwid) ?? []) pmids.add(Number(p));
    }
    links.push(...(await fetchPublicationsByCoreProjectNums([core], pmids)));
  }
  const listed = new Map<string, Set<string>>();
  for (const l of links) {
    const core = l.coreProjectNum?.toUpperCase();
    if (!core) continue;
    const set = listed.get(core);
    if (set) set.add(String(l.pmid));
    else listed.set(core, new Set([String(l.pmid)]));
  }
  console.log(`RePORTER lists publications for ${listed.size} of ${cores.length} cores.`);
  return listed;
}

async function step2_GrantPublications() {
  console.log("\n=== Step 2: grant_publication materialization ===");

  console.log("Loading WCM grants for join...");
  const grants = await db.write.grant.findMany({
    where: { awardNumber: { not: null } },
    select: { id: true, cwid: true, awardNumber: true },
  });
  const nihGrants: LinkGrant[] = grants.flatMap((g) => {
    const core = coreProjectNum(g.awardNumber);
    return core ? [{ id: g.id, cwid: g.cwid, core }] : [];
  });
  const cwids = [...new Set(nihGrants.map((g) => g.cwid))];
  const cores = [...new Set(nihGrants.map((g) => g.core))];
  console.log(`${grants.length} grants, ${cores.length} distinct core project numbers.`);

  const pubs = await db.write.publication.findMany({ select: { pmid: true } });
  const ourPmids = new Set(pubs.map((p) => p.pmid));
  console.log(`${ourPmids.size} publications in our DB.`);

  const authored = new Map<string, Set<string>>();
  for (const batch of chunks(cwids, 500)) {
    const rows = await db.write.publicationAuthor.findMany({
      where: { cwid: { in: batch }, isConfirmed: true },
      select: { cwid: true, pmid: true },
    });
    for (const r of rows) {
      if (!r.cwid) continue;
      const mine = authored.get(r.cwid);
      if (mine) mine.add(r.pmid);
      else authored.set(r.cwid, new Set([r.pmid]));
    }
  }

  const listed = await loadReporterLinks(nihGrants, cores, authored);

  // PubMed's grant tags. Their RePORTER counterpart in this table is the
  // WCM-only mirror and is deliberately not read (#2182).
  console.log("Loading PubMed grant tags from reciterdb...");
  const pubmedLinks: PubmedLink[] = [];
  if (cwids.length > 0) {
    await withReciterConnection(async (conn) => {
      for (const batch of chunks(cwids, 500)) {
        const rows = (await conn.query(
          `SELECT personIdentifier, pmid, core_project_num, reciterdb_first_seen
           FROM grant_provenance
           WHERE source_reciterdb = 1 AND personIdentifier IN (?)`,
          [batch],
        )) as PubmedLink[];
        pubmedLinks.push(...rows);
      }
    });
  }
  console.log(`Got ${pubmedLinks.length} PubMed grant tags.`);

  // The table is rebuilt below, so carry over when each link was first seen.
  const previous = await db.write.grantPublication.findMany({
    where: { sourceReporter: true, reporterFirstSeen: { not: null } },
    select: { grantId: true, pmid: true, reporterFirstSeen: true },
  });
  const toInsert = buildGrantPublicationRows({
    grants: nihGrants,
    ourPmids,
    authored,
    listed,
    pubmedLinks,
    firstSeen: new Map(previous.map((p) => [`${p.grantId}|${p.pmid}`, p.reporterFirstSeen!])),
    now: new Date(),
  });
  const inReporter = toInsert.filter((r) => r.sourceReporter).length;
  console.log(
    `${toInsert.length} (grant, pmid) pairs to materialize ` +
    `(${inReporter} listed by RePORTER, ${toInsert.length - inReporter} tagged by PubMed only).`
  );

  // Either source can come back empty or cut short without an error. Rebuilding
  // from that would drop links, or mark real ones "Lower confidence", so check
  // the whole set and the RePORTER side before the delete runs.
  assertSourceVolume("reporter:grant-publication-bridge", {
    incoming: toInsert.length,
    existing: await db.write.grantPublication.count({
      where: { grantId: { in: grants.map((g) => g.id) } },
    }),
    maxDropPct: 50,
  });
  assertSourceVolume("reporter:publication-links", {
    incoming: inReporter,
    existing: await db.write.grantPublication.count({ where: { sourceReporter: true } }),
    maxDropPct: 20,
  });

  // Truncate-reload in ONE interactive transaction so a mid-write crash — or a
  // reader landing between the delete and the insert — can never observe an
  // empty or half-rebuilt bridge (every grant's pub count would otherwise read
  // 0 for the duration of the ~100k-row reload). deleteMany WHERE grantId
  // IN (...) stays scoped to the grants we loaded (safer than a full TRUNCATE).
  // Timeout raised above the 5 s interactive default for the batched reload —
  // clinical-trials' replaceAll is the in-repo model.
  console.log("Rebuilding grant_publication rows for these grants (transactional)...");
  const allGrantIds = grants.map((g) => g.id);
  let deleted = 0;
  let inserted = 0;
  await db.write.$transaction(
    async (tx) => {
      for (const batch of chunks(allGrantIds, 1000)) {
        const r = await tx.grantPublication.deleteMany({
          where: { grantId: { in: batch } },
        });
        deleted += r.count;
      }
      // toInsert=[] (guarded above by assertSourceVolume) ⇒ the loop is a no-op
      // and the bridge is simply cleared — atomically — for these grants.
      for (const batch of chunks(toInsert, 1000)) {
        await tx.grantPublication.createMany({ data: batch });
        inserted += batch.length;
        if (inserted % 5000 === 0) {
          console.log(`  ...${inserted}/${toInsert.length}`);
        }
      }
    },
    { timeout: 120_000, maxWait: 10_000 },
  );
  console.log(`Rebuilt grant_publication bridge: -${deleted} +${inserted}.`);
}

async function step3_ResolveMeshDescriptors() {
  console.log("\n=== Step 3: MeSH descriptor resolution (issue #295) ===");

  // Load every grant; resolve only those carrying RePORTER keywords. The
  // table is small (~10K rows) so a full load + JS filter is simpler and
  // safer than a JSON-column WHERE clause.
  console.log("Loading grants from Postgres...");
  const grants = await db.write.grant.findMany({
    select: {
      id: true,
      keywords: true,
      meshDescriptorUis: true,
      meshResolutionCoverage: true,
    },
  });
  const withKeywords = grants.filter(
    (g) => Array.isArray(g.keywords) && (g.keywords as unknown[]).length > 0,
  );
  console.log(`${grants.length} grants, ${withKeywords.length} with keywords.`);

  let grantsWithDescriptors = 0;
  const toUpdate: Array<{
    id: string;
    meshDescriptorUis: string[] | null;
    meshResolutionCoverage: number | null;
  }> = [];

  for (const g of withKeywords) {
    const keywords = (g.keywords as unknown[]).filter(
      (x): x is string => typeof x === "string",
    );
    const next = await resolveGrantKeywords(keywords);
    if (next.meshDescriptorUis) grantsWithDescriptors++;
    // Diff-only write — skip when neither column changed, so a no-op re-run
    // touches 0 rows and does not advance `meshResolvedAt` (idempotency).
    const uisChanged =
      JSON.stringify(g.meshDescriptorUis ?? null) !==
      JSON.stringify(next.meshDescriptorUis);
    const coverageChanged =
      g.meshResolutionCoverage !== next.meshResolutionCoverage;
    if (uisChanged || coverageChanged) {
      toUpdate.push({ id: g.id, ...next });
    }
  }

  console.log(
    `${grantsWithDescriptors}/${withKeywords.length} grants resolved to ≥1 descriptor. ` +
      `${toUpdate.length} need update.`,
  );

  if (toUpdate.length === 0) {
    console.log("Nothing to write.");
    return;
  }

  console.log(`Updating ${toUpdate.length} grant rows...`);
  const resolvedAt = new Date();
  let updated = 0;
  for (const batch of chunks(toUpdate, UPDATE_BATCH)) {
    await db.write.$transaction(
      batch.map((u) =>
        db.write.grant.update({
          where: { id: u.id },
          data: {
            meshDescriptorUis: u.meshDescriptorUis ?? Prisma.DbNull,
            meshResolutionCoverage: u.meshResolutionCoverage,
            meshResolvedAt: resolvedAt,
          },
        }),
      ),
    );
    updated += batch.length;
    if (updated % (UPDATE_BATCH * 5) === 0) {
      console.log(`  ...${updated}/${toUpdate.length}`);
    }
  }
  console.log(`Updated ${updated} grant rows.`);
}

async function main() {
  const start = Date.now();
  try {
    await step1_GrantAbstracts();
    await step2_GrantPublications();
    await step3_ResolveMeshDescriptors();
  } finally {
    // Close the ReciterDB pool here (withEtlRun never touches it). The Prisma
    // db.write disconnect is deferred to the entrypoint below: withEtlRun writes
    // the etl_run success/failure row AFTER main() returns, so disconnecting here
    // would make that write auto-reopen the Prisma pool with nothing left to
    // close it — the script would hang after "Done in …s." rather than exiting.
    await closeReciterPool();
  }
  console.log(`\nDone in ${((Date.now() - start) / 1000).toFixed(1)}s.`);
}

// Disconnect only AFTER withEtlRun has written its etl_run row (on both the
// success and failure paths), then let the empty event loop exit the process.
// `process.exitCode` (not `process.exit`) so the `.finally` cleanup still runs.
withEtlRun("Reporter", main)
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(disconnect);
