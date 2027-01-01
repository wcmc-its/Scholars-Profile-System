/**
 * DynamoDB ETL — Phase 4f + Phase 2 D-02 + Phase 8 D-03 (Block 2b retired) + Issue #316.
 *
 * Four projection blocks land ReCiterAI ground truth into MySQL:
 *
 *   1. TAXONOMY#  → topic                  (parent topic catalog; #2166 full reconcile —
 *                                          upserts current topics, skips ReciterAI's
 *                                          excluded_topics, prunes anything this run
 *                                          didn't write)
 *   2. TOPIC#     → publication_topic      (~78,103 rows; per-pub × scholar × parent_topic triples)
 *   3. FACULTY#   → topic_assignment       (Q6 minimal projection — preserved unchanged)
 *   4. IMPACT#    → publication             (issue #316; global per-pmid impact score + GPT justification;
 *                                          also the translational stage, ./translational-stage-mapper.ts)
 *
 * The TAXONOMY# + TOPIC# blocks are the Phase 2 D-02 candidate (e) projection
 * locked in .planning/phases/02-algorithmic-surfaces-and-home-composition/02-SCHEMA-DECISION.md.
 * The FACULTY# block stays as-is for backwards compatibility; future plans may
 * retire topic_assignment after Phase 2 surfaces validate against publication_topic.
 *
 * Phase 8 D-03 retirement: the legacy slug-derived sub-topic upsert (formerly
 * a TOPIC# -> sub-topic block that derived labels client-side from the slug
 * and wrote a hard-coded null description) is removed. The Hierarchy ETL
 * (etl/hierarchy/index.ts), which runs immediately before this script per the
 * D-04 orchestrator order, is the SOLE writer of the Subtopic table from this
 * point forward -- it sources display_name and short_description from the
 * canonical reciterai-hierarchy artifact rather than deriving them client-side.
 * Block 3 below still references Subtopic.id via publication_topic.primarySubtopicId
 * / subtopicIds[]; the graceful-skip behavior on missing FK rows handles the
 * rare case where Hierarchy ETL fails on a given day (Q5' fail-isolated semantics).
 *
 * Issue #316 — IMPACT# projection. Probe confirms IMPACT# is per-pmid only
 * (PK=IMPACT#pmid_<pmid>, SK=SCORE), with attributes { impact_score, justification,
 * model }. The schema decision (.planning/drafts/316-impact-etl/schema-decision.md)
 * lands these onto Publication directly rather than PublicationScore (which is
 * per-(cwid, pmid) — wrong scope) or a sibling table (redundant with Publication).
 * Block 2 (TOPIC#) is also extended to persist `rationale` and `synopsis`, which
 * the scan already reads but previously discarded. The downstream MAX-collapse
 * workaround in lib/api/profile.ts:482-491 retires in PR-B once readers migrate
 * to Publication.impactScore; PublicationTopic.impactScore continues to be
 * populated as a denormalized mirror during the transition.
 *
 * Issue #91 — Block 2 gains a post-write regression guard
 * (./publication-topic-guard.ts): an empty TOPIC# -> publication_topic
 * projection silently blanked every subtopic page, so the guard now
 * fails the run loudly instead of reporting a hollow success.
 *
 * Issue #348 — Block 2's per-record mapping moves to a pure, unit-tested
 * module (./publication-topic-mapper.ts), and it stops dropping rows with
 * an empty author_position: ReCiterAI emits "" on ~52% of TOPIC# items,
 * and discarding them built publication_topic from only ~half the data.
 * Such rows now land with authorPosition="".
 *
 * Env:
 *   AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_DEFAULT_REGION (or AWS_REGION)
 *   SCHOLARS_DYNAMODB_TABLE  (default: reciterai)
 *
 * Usage: `npm run etl:dynamodb`
 */
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { Prisma } from "@/lib/generated/prisma/client";
import { db, disconnect } from "../../lib/db";
import { clearTopicRebuildWindow } from "../../lib/etl-state";
import { resolveTopTopicByPmid } from "./top-topic-resolver";
import { assertPublicationTopicPopulated } from "./publication-topic-guard";
import { planPublicationTopicPrune } from "./publication-topic-prune";
import { buildPublicationTopicWrites } from "./publication-topic-mapper";
import {
  buildTranslationalStageWrites,
  groupSubstageWrites,
  groupTranslationalStageWrites,
  impactRecordPmid,
} from "./translational-stage-mapper";
import { buildScholarToolWrites } from "./scholar-tool-mapper";
import { projectPublicationCores } from "./publication-core-mapper";
import { planPublicationCorePrune } from "./publication-core-prune";
import { buildCoreStaffWrites } from "./core-staff-mapper";
import { CORE_CATALOG, CORE_CATALOG_SOURCE } from "./core-catalog";
import { resolveScholarToolSource } from "../../lib/etl/scholar-tool-source";
import {
  emitOpportunityCorpusFreshnessMetric,
  projectGrantOpportunities,
} from "./grant-opportunity-etl";
import { guardedReplace } from "./projection-replace";
import { partitionRecords } from "./partition";
import { buildAreaSignalWrites, projectAreaSignals } from "./area-signal-mapper";
import {
  CORES_SOURCE,
  DRIFT_SOURCES,
  GRANTS_SOURCE,
  PRODUCER_STAGES,
  buildCoresRecencyWrite,
  buildDriftRunWrites,
  buildProducerRunWrites,
  buildRecencyWrite,
  latestCoreScoredAt,
} from "./producer-run-mapper";
import { parseManifestGeneratedAt } from "@/lib/etl/freshness-anchor";
import { fetchExcludedTopicIds } from "./excluded-topics";
import { planTopicPrune } from "./topic-prune";


/** A core the engine emitted nothing for this run: its rows are RETAINED, not
 *  pruned, so one quiet producer cannot empty a whole review queue overnight.
 *  Loud on purpose — this is a producer question, not routine ETL noise. */
function warnHeldCores(held: readonly { pmid: string; coreId: string }[]): void {
  const byCore = new Map<string, number>();
  for (const k of held) byCore.set(k.coreId, (byCore.get(k.coreId) ?? 0) + 1);
  console.warn(
    `publication_core prune HELD BACK ${held.length} row(s) across ${byCore.size} core(s) ` +
      "that received ZERO writes this run (engine emitted nothing for them -- investigate " +
      "upstream rather than deleting a live queue): " +
      [...byCore].map(([id, n]) => `core ${id}=${n}`).join(", "),
  );
}

const TABLE = process.env.SCHOLARS_DYNAMODB_TABLE ?? "reciterai";
/** Shared ReciterAI artifacts bucket — same one etl/tools and etl/spotlight read. */
const ARTIFACTS_BUCKET = process.env.ARTIFACTS_BUCKET ?? "wcmc-reciterai-artifacts";
const GRANTS_MANIFEST_KEY = "grants/latest/manifest.json";
const REGION = process.env.AWS_DEFAULT_REGION ?? process.env.AWS_REGION ?? "us-east-1";

async function main() {
  const start = Date.now();
  const run = await db.write.etlRun.create({
    data: { source: "ReCiterAI-projection", status: "running" },
  });

  try {
    const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }));

    // ===================================================================
    // Single unfiltered table scan (#1514)
    // ===================================================================
    // A filtered DynamoDB Scan still reads (and bills) the ENTIRE table — the
    // FilterExpression runs server-side AFTER the read. This ETL used to run six
    // separate `begins_with` scans over the same table (one per prefix, Blocks
    // 1–6), for ~6× the table read + wall-clock per run. Collapse them to ONE
    // unfiltered paginated scan and partition the items in memory
    // (./partition.ts). Blocks below read their bucket instead of re-scanning;
    // Block 7 (GRANT#) still runs its own scan in grant-opportunity-etl.ts.
    //
    // ponytail: this buffers the whole table into `all` before partitioning —
    // the ceiling is task memory. It is fine at today's volumes (topics ~78k is
    // the dominant bucket either way, and the six buckets share item objects
    // with `all` rather than copying). If the table outgrows the task's memory,
    // the upgrade path is streaming / per-page partitioning (partition each page
    // and drain buckets as blocks finish) rather than materializing `all`.
    console.log(`Scanning ${TABLE} in a single unfiltered pass (paginated)...`);
    const all: Array<Record<string, unknown>> = [];
    let scanned = 0;
    {
      let lastKey: Record<string, unknown> | undefined;
      let pages = 0;
      do {
        const resp = await ddb.send(
          new ScanCommand({ TableName: TABLE, ExclusiveStartKey: lastKey }),
        );
        for (const it of resp.Items ?? []) all.push(it as Record<string, unknown>);
        scanned += resp.ScannedCount ?? 0;
        pages += 1;
        if (pages % 10 === 0) {
          console.log(`  ...scanned ${all.length} items so far (${pages} pages)`);
        }
        lastKey = resp.LastEvaluatedKey;
      } while (lastKey);
    }
    const buckets = partitionRecords(all);
    console.log(
      `Single scan complete: ~${scanned} items examined; partitioned into ` +
        `tax=${buckets.tax.length}, topics=${buckets.topics.length}, ` +
        `faculty=${buckets.faculty.length}, impact=${buckets.impact.length}, ` +
        `tools=${buckets.tools.length}, cores=${buckets.cores.length}, ` +
        `coreStaff=${buckets.coreStaff.length}, ` +
        `producerRuns=${buckets.producerRuns.length}, ` +
        `driftDays=${buckets.driftDays.length}, areaSignals=${buckets.areaSignals.length}.`,
    );

    // ===================================================================
    // Block 1: TAXONOMY# → topic  (Phase 2 D-02 candidate (e))
    // ===================================================================
    console.log(`Scanning ${TABLE} for TAXONOMY# records...`);
    const taxItems = buckets.tax;
    console.log(`Found ${taxItems.length} TAXONOMY# record(s).`);

    // The probe confirms there is exactly one TAXONOMY#taxonomy_v2 record carrying
    // the full topics[] array; we still iterate defensively so a future taxonomy_v3
    // record (if added) lands without code changes.
    //
    // #2166 — TAXONOMY# is additive-only ground truth: it never drops a retired
    // topic, and it doesn't filter out ReciterAI's excluded_topics (governance
    // list co-published in the hierarchy artifact; see ./excluded-topics.ts).
    // Skip excluded ids here, then prune (below) any existing `topic` row this
    // run didn't (re)write — retired-from-TAXONOMY# and newly-excluded topics
    // are the same case: absent from this run's write set.
    const excludedTopicIds = await fetchExcludedTopicIds();
    let topicRowsUpserted = 0;
    let topicRowsExcluded = 0;
    const upsertedTopicIds: string[] = [];
    for (const tax of taxItems) {
      const taxonomyVersion = String(tax.taxonomy_version ?? tax.PK.replace("TAXONOMY#", ""));
      const source = `reciterai-${taxonomyVersion}`;
      const topics = Array.isArray(tax.topics) ? tax.topics : [];
      console.log(
        `Upserting ${topics.length} topic rows from ${tax.PK} (taxonomy_version=${taxonomyVersion})...`,
      );
      // Sequential upsert — 68 rows is trivial and guarantees deterministic ordering
      // for FK targets used by the TOPIC# block below.
      for (const t of topics) {
        if (!t || typeof t.id !== "string" || typeof t.label !== "string") continue;
        if (excludedTopicIds.has(t.id)) {
          topicRowsExcluded += 1;
          continue;
        }
        await db.write.topic.upsert({
          where: { id: t.id },
          create: {
            id: t.id,
            label: t.label,
            description: typeof t.description === "string" ? t.description : null,
            source,
            refreshedAt: new Date(),
          },
          update: {
            label: t.label,
            description: typeof t.description === "string" ? t.description : null,
            source,
            refreshedAt: new Date(),
          },
        });
        topicRowsUpserted += 1;
        upsertedTopicIds.push(t.id);
      }
    }
    console.log(
      `Topic upserts complete: ${topicRowsUpserted} rows (${topicRowsExcluded} skipped as excluded).`,
    );

    // #2166 follow-up — TAXONOMY# (parent catalog) and TOPIC# (per-paper
    // scores) can drift out of sync: a topic absent from this run's
    // TAXONOMY# scan may still have live TOPIC# entries (ReciterAI dropped
    // it from the catalog before finishing per-paper rescoring). Deleting it
    // anyway would silently orphan those papers' topic assignment. Tally
    // which parent topic ids this run's TOPIC# scan actually references —
    // buckets.topics is already fully materialized from the single scan
    // above — so the prune can tell "genuinely retired" (zero live entries)
    // apart from "catalog/per-paper desync" (still has entries). Excluded
    // topics are NOT given this protection: exclusion is a deliberate
    // governance decision that overrides any live per-paper data.
    const topicActivityCounts = new Map<string, number>();
    for (const it of buckets.topics) {
      if (typeof it.PK !== "string" || !it.PK.startsWith("TOPIC#")) continue;
      const id = it.PK.slice("TOPIC#".length);
      topicActivityCounts.set(id, (topicActivityCounts.get(id) ?? 0) + 1);
    }

    // #2166 keyed prune — retire `topic` rows this run's TAXONOMY# scan (minus
    // exclusions) no longer covers, UNLESS they still have live TOPIC# entries
    // (held back instead — see above). Gated by the same guardedReplace floor
    // as the publication_topic prune below, so a partial/empty scan never
    // wipes the catalog.
    const existingTopicIds = (await db.write.topic.findMany({ select: { id: true } })).map(
      (t) => t.id,
    );
    const topicPrunePlan = planTopicPrune(upsertedTopicIds, existingTopicIds, existingTopicIds.length, {
      excludedIds: excludedTopicIds,
      liveActivityIds: new Set(topicActivityCounts.keys()),
    });
    if (!topicPrunePlan.prune) {
      console.warn(
        `topic prune SKIPPED -- ${topicPrunePlan.reason}; retaining stale/excluded topic rows this run.`,
      );
    } else {
      if (topicPrunePlan.held.length > 0) {
        console.warn(
          `topic prune HELD BACK ${topicPrunePlan.held.length} topic(s) absent from TAXONOMY# but still ` +
            `carrying live TOPIC# entries this run (taxonomy/per-paper desync -- investigate upstream): ` +
            topicPrunePlan.held.map((id) => `${id}=${topicActivityCounts.get(id) ?? 0}`).join(", "),
        );
      }
      if (topicPrunePlan.stale.length === 0) {
        console.log("topic prune: no stale topics.");
      } else {
        const pruneRes = await db.write.topic.deleteMany({
          where: { id: { in: topicPrunePlan.stale } },
        });
        console.log(
          `topic prune: removed ${pruneRes.count} retired/excluded topic row(s): ${topicPrunePlan.stale.join(", ")}.`,
        );
      }
    }

    const topicCount = await db.write.topic.count();
    const heldCount = topicPrunePlan.prune ? topicPrunePlan.held.length : 0;
    console.log(
      `topic table count: ${topicCount} (this run wrote ${upsertedTopicIds.length}` +
        (heldCount > 0 ? `, held back ${heldCount} pending taxonomy/TOPIC# desync` : "") +
        `).`,
    );
    if (topicCount < upsertedTopicIds.length) {
      console.warn(
        `WARN: topic count ${topicCount} is below this run's ${upsertedTopicIds.length} upserted ids — investigate TAXONOMY# probe output / prune-skip reason above.`,
      );
    }

    // ===================================================================
    // Block 2: TOPIC# → publication_topic  (Phase 2 D-02 candidate (e))
    // ===================================================================
    // Pre-load the active scholar set to skip rows that would violate the
    // publication_topic.cwid → scholar.cwid FK (rather than failing the whole ETL).
    // Filter matches the existing FACULTY# block below (deletedAt: null + status: active)
    // so both projections agree on which scholars are in scope.
    const ourScholars = await db.write.scholar.findMany({
      where: { deletedAt: null, status: "active" },
      select: { cwid: true },
    });
    const ourCwidSet = new Set(ourScholars.map((s) => s.cwid));

    // Pre-load the topic id set for the TOPIC# parent_topic_id FK precheck. Any
    // TOPIC# row referencing a parent that is no longer in TAXONOMY# would also
    // violate FK; rare but worth defending against.
    const knownTopics = await db.write.topic.findMany({ select: { id: true } });
    const knownTopicIds = new Set(knownTopics.map((t) => t.id));

    // Pre-load known publication PMIDs. ReCiterAI's TOPIC# scope can include
    // PMIDs that haven't yet been ingested into our `publication` table (the
    // PubMed ETL runs separately); upserting those would violate
    // publication_topic.pmid → publication.pmid FK. Skip them with a counted
    // log line, same pattern as the scholar/parent-topic guards.
    const knownPubs = await db.write.publication.findMany({ select: { pmid: true, year: true } });
    const knownPmidSet = new Set(knownPubs.map((p) => p.pmid));
    // Fallback for TOPIC# items missing their own `year` (#2166) — see
    // ./publication-topic-mapper.ts for why this is needed.
    const pubYearByPmid = new Map(
      knownPubs.filter((p) => p.year !== null).map((p) => [p.pmid, p.year as number]),
    );

    console.log(`Scanning ${TABLE} for TOPIC# records (paginated)...`);
    const topicItems = buckets.topics;
    console.log(`Found ${topicItems.length} TOPIC# records (expected ~78,103 per probe).`);

    // Map TOPIC# records to publication_topic writes. The per-record
    // classification — FK guards, the required-field check, and the #348
    // empty-author_position relax — is pure and unit-tested; see
    // ./publication-topic-mapper.ts. Skip reasons are tallied by category
    // so the ETL bookkeeping stays auditable.
    const mapResult = buildPublicationTopicWrites(topicItems, {
      knownTopicIds,
      ourCwidSet,
      knownPmidSet,
      pubYearByPmid,
    });
    const writes = mapResult.writes;
    let pubTopicRowsUpserted = 0;
    console.log(
      `publication_topic candidates: ${writes.length} (skipped: ` +
        `${mapResult.skippedMissingScholar} missing scholar, ` +
        `${mapResult.skippedMissingTopic} missing parent topic, ` +
        `${mapResult.skippedMissingPublication} missing publication, ` +
        `${mapResult.skippedMissingFields} missing required fields; ` +
        `${mapResult.emptyAuthorPosition} landed with empty author_position).`,
    );

    // Idempotent upsert keyed on the composite (pmid, cwid, parentTopicId).
    // Batch via Promise.all in chunks of 100 — Aurora MySQL handles this fine
    // and bounds open connection/transaction count for the local mariadb adapter.
    const BATCH = 100;
    for (let i = 0; i < writes.length; i += BATCH) {
      const chunk = writes.slice(i, i + BATCH);
      await Promise.all(
        chunk.map((w) =>
          db.write.publicationTopic.upsert({
            where: {
              pmid_cwid_parentTopicId: {
                pmid: w.pmid,
                cwid: w.cwid,
                parentTopicId: w.parentTopicId,
              },
            },
            create: {
              pmid: w.pmid,
              cwid: w.cwid,
              parentTopicId: w.parentTopicId,
              primarySubtopicId: w.primarySubtopicId,
              subtopicIds: w.subtopicIds,
              subtopicConfidences: w.subtopicConfidences,
              score: w.score,
              rationale: w.rationale,
              authorPosition: w.authorPosition,
              year: w.year,
            },
            update: {
              primarySubtopicId: w.primarySubtopicId,
              subtopicIds: w.subtopicIds,
              subtopicConfidences: w.subtopicConfidences,
              score: w.score,
              rationale: w.rationale,
              authorPosition: w.authorPosition,
              year: w.year,
            },
          }),
        ),
      );
      pubTopicRowsUpserted += chunk.length;
      if ((i / BATCH) % 50 === 0) {
        console.log(
          `  ...upserted ${pubTopicRowsUpserted}/${writes.length} publication_topic rows`,
        );
      }
    }
    console.log(`publication_topic upserts complete: ${pubTopicRowsUpserted} rows.`);

    // ----- Block 2 regression guard (issue #91) ------------------------
    // Issue #91 shipped only an operational fix (re-run the ETL) and left
    // publication_topic able to silently land empty again. This gate
    // fails the run loudly when the table would leave every subtopic page
    // blank — see ./publication-topic-guard.ts for the two failure modes.
    // Throwing here marks etl_run `failed`, exits non-zero, and surfaces
    // as FAIL in the daily orchestrator. Blocks 2b/2c/3/4 are skipped:
    // 2b/2c derive from the same TOPIC# scan and are equally suspect, and
    // 3/4 are idempotent — they refresh on the next cycle.
    const pubTopicTableCount = await db.write.publicationTopic.count();
    assertPublicationTopicPopulated({
      tableCount: pubTopicTableCount,
      scannedCount: topicItems.length,
      upsertedCount: pubTopicRowsUpserted,
    });
    console.log(`publication_topic guard OK: ${pubTopicTableCount} total rows.`);

    // ----- Block 2 keyed prune (#1511) ---------------------------------
    // The upsert loop only ADDS/updates triples; a (pmid, cwid, parentTopicId)
    // that ReciterAI dropped this run (a paper that fell out of a topic) is
    // never removed, so the stale row persists and keeps the paper on a
    // subtopic page it no longer belongs to. Delete the existing keys absent
    // from this run's write set -- but only when the write set clears the
    // guardedReplace floor, so a partial/truncated TOPIC# scan can never
    // mass-delete (mirrors the sibling projections' floor semantics). The guard
    // above already failed the run on an empty table / all-rejected scan, so
    // this only runs after a plausibly-complete upsert. Delete-only, so it needs
    // no transaction: a partial prune is safe (the next run finishes it).
    const existingPubTopicKeys = await db.write.publicationTopic.findMany({
      select: { pmid: true, cwid: true, parentTopicId: true },
    });
    const prunePlan = planPublicationTopicPrune(
      writes,
      existingPubTopicKeys,
      pubTopicTableCount,
    );
    if (!prunePlan.prune) {
      console.warn(
        `publication_topic prune SKIPPED -- ${prunePlan.reason}; likely a ` +
          "partial TOPIC# scan, retaining stale rows this run.",
      );
    } else if (prunePlan.stale.length === 0) {
      console.log("publication_topic prune: no stale associations.");
    } else {
      let pruned = 0;
      const PRUNE_BATCH = 200;
      for (let i = 0; i < prunePlan.stale.length; i += PRUNE_BATCH) {
        const chunk = prunePlan.stale.slice(i, i + PRUNE_BATCH);
        const res = await db.write.publicationTopic.deleteMany({
          where: {
            OR: chunk.map((k) => ({
              pmid: k.pmid,
              cwid: k.cwid,
              parentTopicId: k.parentTopicId,
            })),
          },
        });
        pruned += res.count;
      }
      console.log(`publication_topic prune: removed ${pruned} stale association(s).`);
    }

    // ===================================================================
    // Block 2b: TOPIC#.top_topic_id → publication.top_topic_id  (issue #325)
    // ===================================================================
    // ReciterAI #68 lands `top_topic_id` on every TOPIC# row — argmax of the
    // per-paper topic-score vector among topics above the 0.3 floor (deterministic
    // tiebreak upstream). The value is per-paper; producer denormalizes across
    // the N TOPIC# rows for one pmid. We collapse to first-non-empty per pmid
    // and write once to publication.top_topic_id. Forward-compatible: if some
    // pmids haven't been backfilled yet (the field is missing on their rows),
    // those publications keep top_topic_id=NULL until the next producer rebuild.
    //
    // Pure resolution lives in `./top-topic-resolver.ts` so the per-pmid
    // collapse + FK guards can be unit-tested without a DDB scan.
    const {
      byPmid: topTopicByPmid,
      skippedUnknownTopic: topTopicSkippedUnknown,
      perPmidConflicts: topTopicConflicts,
    } = resolveTopTopicByPmid(topicItems, knownPmidSet, knownTopicIds);

    // Group by topTopicId so each updateMany batches all pmids that share a
    // value (cuts the round-trip count from O(pmids) to O(distinct_top_topics)).
    let topTopicPmidsUpdated = 0;
    const groupsByTopTopic = new Map<string, string[]>();
    for (const [pmid, tt] of topTopicByPmid) {
      const arr = groupsByTopTopic.get(tt) ?? [];
      arr.push(pmid);
      groupsByTopTopic.set(tt, arr);
    }
    const TOP_TOPIC_BATCH = 1000;
    for (const [tt, pmids] of groupsByTopTopic) {
      for (let i = 0; i < pmids.length; i += TOP_TOPIC_BATCH) {
        const chunk = pmids.slice(i, i + TOP_TOPIC_BATCH);
        const res = await db.write.publication.updateMany({
          where: { pmid: { in: chunk } },
          data: { topTopicId: tt },
        });
        topTopicPmidsUpdated += res.count;
      }
    }
    console.log(
      `top_topic_id updates: ${topTopicPmidsUpdated} pmids set across ${groupsByTopTopic.size} target topics ` +
        `(skipped ${topTopicSkippedUnknown} unknown topic ids; ${topTopicConflicts} per-pmid conflicts).`,
    );
    if (topTopicByPmid.size === 0 && topTopicSkippedUnknown === 0) {
      console.warn(
        "WARN: zero TOPIC# rows carried top_topic_id — producer rollout (ReciterAI #68) may not have reached this dataset yet.",
      );
    }

    // ===================================================================
    // Block 2c: TOPIC#.synopsis → publication.synopsis  (issue #329)
    // ===================================================================
    // Same shape as Block 2b: TOPIC#.synopsis is per-paper, denormalized
    // across the N TOPIC# rows for one pmid. The migration moved the column
    // off `publication_topic` (per-(pmid,cwid,topic)) onto `publication`
    // (per-pmid). Collapse to first-non-empty per pmid and write once.
    const synopsisByPmid = new Map<string, string>();
    for (const it of topicItems) {
      const s = typeof it.synopsis === "string" && it.synopsis ? it.synopsis : "";
      if (!s) continue;
      const pmidStr =
        typeof it.pmid === "number" && Number.isFinite(it.pmid)
          ? String(it.pmid)
          : typeof it.pmid === "string" && /^\d+$/.test(it.pmid.trim())
            ? it.pmid.trim()
            : "";
      if (!pmidStr || !knownPmidSet.has(pmidStr)) continue;
      if (!synopsisByPmid.has(pmidStr)) synopsisByPmid.set(pmidStr, s);
      // Producer invariant says all TOPIC# rows for one pmid carry the same
      // synopsis. First-seen wins — same convention as top_topic_id.
    }

    let synopsisRowsUpdated = 0;
    const SYNOPSIS_BATCH = 500;
    const synopsisEntries = [...synopsisByPmid.entries()];
    for (let i = 0; i < synopsisEntries.length; i += SYNOPSIS_BATCH) {
      const chunk = synopsisEntries.slice(i, i + SYNOPSIS_BATCH);
      // updateMany doesn't support per-row data, and synopsis text differs
      // per pmid. One round-trip per pmid in the chunk; Promise.all bounds
      // the open connection count via the existing connection pool.
      await Promise.all(
        chunk.map(([pmid, synopsis]) =>
          db.write.publication.updateMany({
            where: { pmid },
            data: { synopsis },
          }),
        ),
      );
      synopsisRowsUpdated += chunk.length;
    }
    console.log(`synopsis updates: ${synopsisRowsUpdated} pmids set on publication.`);

    // ===================================================================
    // Block 3: FACULTY# → topic_assignment  (existing Q6 minimal projection)
    // ===================================================================
    // PRESERVED UNCHANGED from Phase 4f. Future plans may retire topic_assignment
    // once the Phase 2 surfaces validate against publication_topic.
    console.log(`Active scholars: ${ourCwidSet.size}; scanning ${TABLE} for FACULTY# records...`);

    const items = buckets.faculty;
    console.log(`Scanned ~${scanned} items, kept ${items.length} FACULTY# records.`);

    if (items.length > 0) {
      console.log("Sample record:", JSON.stringify(items[0], null, 2).slice(0, 500));
    }

    type TopicRow = { cwid: string; topic: string; score: number };
    const rows: TopicRow[] = [];
    // #742 v3.1 C3 — collect ReciterAI FACULTY# scale metrics per scholar (h-index,
    // first/last-author counts, scored-pub count) for the overview generator's
    // framing. Collected for every in-scope cwid, even ones with no top_topics.
    type FacultyMetric = {
      cwid: string;
      hIndex: number | null;
      firstAuthorCount: number | null;
      lastAuthorCount: number | null;
      scoredPubCount: number | null;
    };
    const num = (v: unknown): number | null =>
      typeof v === "number" && Number.isFinite(v) ? v : null;
    const metrics: FacultyMetric[] = [];
    for (const it of items) {
      const m = it.PK.match(/^FACULTY#cwid_(.+)$/);
      if (!m) continue;
      const cwid = m[1];
      if (!ourCwidSet.has(cwid)) continue;
      metrics.push({
        cwid,
        hIndex: num(it.h_index),
        firstAuthorCount: num(it.first_author_count),
        lastAuthorCount: num(it.last_author_count),
        scoredPubCount: num(it.scored_pub_count),
      });
      const tt = it.top_topics;
      if (!Array.isArray(tt)) continue;
      for (const t of tt as Array<Record<string, unknown>>) {
        const topic =
          (typeof t.topic === "string" && t.topic) ||
          (typeof t.topic_id === "string" && t.topic_id) ||
          null;
        const score =
          typeof t.score === "number"
            ? t.score
            : typeof t.max_score === "number"
              ? t.max_score
              : null;
        if (!topic || score === null) continue;
        rows.push({ cwid, topic, score });
      }
    }
    console.log(`Built ${rows.length} topic_assignment rows.`);

    console.log("Resetting topic_assignment table...");
    console.log(`Inserting ${rows.length}...`);
    const FACULTY_BATCH = 1000;
    // Atomic, sanity-guarded rebuild (see guardedReplace): refuses an
    // implausible shrink before deleting, and rolls back on a mid-load failure.
    await guardedReplace({
      table: "topic_assignment",
      rows,
      batchSize: FACULTY_BATCH,
      pick: (client) => client.topicAssignment,
      toData: (batch) =>
        batch.map((r) => ({
          cwid: r.cwid,
          topic: r.topic,
          score: r.score,
          source: "ReCiterAI-DynamoDB",
        })),
    });

    // #742 v3.1 C3 — write the FACULTY# scale metrics onto scholar (update-only;
    // scholar rows are created by the ED ETL). Skip scholars with no non-null
    // metric. Promise.all in chunks bounds the open-connection count.
    const metricWrites = metrics.filter(
      (mm) =>
        mm.hIndex !== null ||
        mm.firstAuthorCount !== null ||
        mm.lastAuthorCount !== null ||
        mm.scoredPubCount !== null,
    );
    let scholarMetricsUpdated = 0;
    const METRIC_BATCH = 100;
    for (let i = 0; i < metricWrites.length; i += METRIC_BATCH) {
      const chunk = metricWrites.slice(i, i + METRIC_BATCH);
      await Promise.all(
        chunk.map((mm) =>
          db.write.scholar.updateMany({
            where: { cwid: mm.cwid },
            data: {
              hIndex: mm.hIndex,
              firstAuthorCount: mm.firstAuthorCount,
              lastAuthorCount: mm.lastAuthorCount,
              scoredPubCount: mm.scoredPubCount,
            },
          }),
        ),
      );
      scholarMetricsUpdated += chunk.length;
    }
    console.log(`Scholar FACULTY# metrics updated: ${scholarMetricsUpdated} scholars.`);

    // ===================================================================
    // Block 4: IMPACT# → publication  (issue #316)
    // ===================================================================
    // IMPACT# is per-pmid only (PK=IMPACT#pmid_<pmid>, SK=SCORE). Probe 2026-05-15
    // shows ~7,097 records carrying { impact_score, justification, model }. Lands
    // these as denormalized fields on Publication; PMIDs not in our publication
    // table are skipped (same fail-isolated pattern as Block 2).
    console.log(`Scanning ${TABLE} for IMPACT# records (paginated)...`);
    const impactItems = buckets.impact;
    console.log(`Found ${impactItems.length} IMPACT# records (expected ~7,097 per probe).`);

    let impactSkippedMissingPublication = 0;
    let impactSkippedMissingFields = 0;
    let impactRowsUpserted = 0;
    let impactJustificationLengthSum = 0;
    let impactJustificationCount = 0;

    type ImpactWrite = {
      pmid: string;
      impactScore: Prisma.Decimal;
      impactJustification: string | null;
      impactScoreModel: string | null;
    };

    const impactWrites: ImpactWrite[] = [];
    for (const it of impactItems) {
      const pmidStr = impactRecordPmid(it);
      const scoreNum = typeof it.impact_score === "number" ? it.impact_score : NaN;
      if (!pmidStr || !Number.isFinite(scoreNum)) {
        impactSkippedMissingFields += 1;
        continue;
      }
      if (!knownPmidSet.has(pmidStr)) {
        impactSkippedMissingPublication += 1;
        continue;
      }
      const justification =
        typeof it.justification === "string" && it.justification ? it.justification : null;
      if (justification) {
        impactJustificationLengthSum += justification.length;
        impactJustificationCount += 1;
      }
      impactWrites.push({
        pmid: pmidStr,
        impactScore: new Prisma.Decimal(scoreNum),
        impactJustification: justification,
        impactScoreModel: typeof it.model === "string" && it.model ? it.model : null,
      });
    }
    console.log(
      `IMPACT# candidates: ${impactWrites.length} (skipped: ${impactSkippedMissingPublication} missing publication, ${impactSkippedMissingFields} missing required fields).`,
    );

    // Update-only by pmid. Publication rows are created by the ReCiter ETL; this
    // block only fills in the impact fields on existing rows. `updateMany` with a
    // single-row where clause stays idempotent and avoids `update` throwing on a
    // missing row in the (rare) race where a publication was deleted between
    // knownPmidSet load and write.
    const IMPACT_BATCH = 100;
    for (let i = 0; i < impactWrites.length; i += IMPACT_BATCH) {
      const chunk = impactWrites.slice(i, i + IMPACT_BATCH);
      await Promise.all(
        chunk.map((w) =>
          db.write.publication.updateMany({
            where: { pmid: w.pmid },
            data: {
              impactScore: w.impactScore,
              impactJustification: w.impactJustification,
              impactScoreModel: w.impactScoreModel,
              impactRefreshedAt: new Date(),
            },
          }),
        ),
      );
      impactRowsUpserted += chunk.length;
      if ((i / IMPACT_BATCH) % 20 === 0) {
        console.log(
          `  ...updated ${impactRowsUpserted}/${impactWrites.length} publication impact rows`,
        );
      }
    }
    const avgJustificationLen =
      impactJustificationCount > 0
        ? Math.round(impactJustificationLengthSum / impactJustificationCount)
        : 0;
    console.log(
      `publication impact updates complete: ${impactRowsUpserted} rows; avg justification length ${avgJustificationLen} chars across ${impactJustificationCount} non-null justifications.`,
    );

    // Block 4b: translational stage, from the same IMPACT# items. Planned
    // separately from the impact writes above on purpose: an item with a stage
    // but no numeric impact_score is skipped there and must still land here.
    // Only items carrying a valid stage produce a write -- an item without one
    // is left alone, never nulled, so a degraded or partial scan cannot wipe
    // stages already stored. One updateMany per (stage, confidence) pair and
    // pmid chunk; re-running writes the same values.
    const stagePlan = buildTranslationalStageWrites(impactItems, knownPmidSet);
    const STAGE_BATCH = 1000;
    let stageRowsWritten = 0;
    for (const g of groupTranslationalStageWrites(stagePlan.writes)) {
      for (let i = 0; i < g.pmids.length; i += STAGE_BATCH) {
        const res = await db.write.publication.updateMany({
          where: { pmid: { in: g.pmids.slice(i, i + STAGE_BATCH) } },
          data: {
            translationalStage: g.translationalStage,
            translationalStageConfidence: g.translationalStageConfidence,
          },
        });
        stageRowsWritten += res.count;
      }
    }
    console.log(
      `publication translational stage: ${stageRowsWritten} rows written from ${stagePlan.writes.length} IMPACT# items with a stage (skipped: ${stagePlan.skippedMissingPublication} missing publication, ${stagePlan.skippedUnrecognized} unrecognized stage or confidence value).`,
    );

    // Block 4c: T0 substage labels (in vivo, tests a therapy), from the same
    // IMPACT# items. INTERNAL ONLY columns. Same rule as 4b: only a labelled
    // item writes, so an unlabelled one never clears a stored label.
    let substageRowsWritten = 0;
    for (const g of groupSubstageWrites(impactItems, knownPmidSet)) {
      const { pmids, ...labels } = g;
      for (let i = 0; i < pmids.length; i += STAGE_BATCH) {
        const res = await db.write.publication.updateMany({
          where: { pmid: { in: pmids.slice(i, i + STAGE_BATCH) } },
          data: labels,
        });
        substageRowsWritten += res.count;
      }
    }
    console.log(`publication T0 substage labels: ${substageRowsWritten} rows written.`);

    // ===================================================================
    // Block 5: TOOL# → scholar_tool  (#742 v3.1 C3)
    // ===================================================================
    // #794 — scholar_tool is being repointed to the A2 canonical S3 taxonomy
    // (etl/tools/index.ts). This legacy DDB rollup runs ONLY while
    // SCHOLAR_TOOL_SOURCE=ddb (the reversible default); when flipped to s3,
    // etl:scholar-tool is the sole scholar_tool writer and this block is skipped
    // so the two writers never both rebuild the table in one nightly run.
    let scholarToolRowsInserted = 0;
    if (resolveScholarToolSource() === "ddb") {
      // ReciterAI TOOL# items are per (tool × pmid × cwid) method/instrument
      // observations. Roll them up to one row per (cwid, tool) for the overview
      // generator's `methods` + a future "Methods & Tools" view. Full rebuild
      // (deleteMany + createMany), same shape as the topic_assignment block.
      console.log(`Scanning ${TABLE} for TOOL# records (paginated)...`);
      const toolItems = buckets.tools;
      console.log(`Found ${toolItems.length} TOOL# records.`);

      // The TOOL# PK carries the (sanitized) tool name and each item its
      // tool_category, so the rollup needs no TOOL_INDEX# join — keeps the scan
      // single-prefix. The mapper is pure + unit-tested (./scholar-tool-mapper.ts).
      const toolResult = buildScholarToolWrites(toolItems, { ourCwidSet });
      console.log(
        `scholar_tool candidates: ${toolResult.writes.length} rows ` +
          `(skipped ${toolResult.skippedMissingCwid} out-of-scope cwid, ` +
          `${toolResult.skippedMissingFields} missing tool/pmid).`,
      );

      console.log("Resetting scholar_tool table...");
      const TOOL_BATCH = 500;
      // Atomic, sanity-guarded rebuild (see guardedReplace): refuses an
      // implausible shrink before deleting, and rolls back on a mid-load failure.
      scholarToolRowsInserted = await guardedReplace({
        table: "scholar_tool",
        rows: toolResult.writes,
        batchSize: TOOL_BATCH,
        pick: (client) => client.scholarTool,
        toData: (batch) =>
          batch.map((w) => ({
            cwid: w.cwid,
            toolName: w.toolName,
            category: w.category,
            pmidCount: w.pmidCount,
            maxConfidence: new Prisma.Decimal(w.maxConfidence),
            sampleContext: w.sampleContext,
            pmids: w.pmids,
          })),
      });
      console.log(`scholar_tool inserts complete: ${scholarToolRowsInserted} rows.`);
    } else {
      console.log(
        "SCHOLAR_TOOL_SOURCE=s3 — skipping legacy TOOL# rollup; etl:scholar-tool owns scholar_tool (#794).",
      );
    }

    // ===================================================================
    // Block 6: PUB#/CORE# → core + publication_core  (cores inference, ReciterAI #245)
    // ===================================================================
    // The cores inference engine writes one item per (publication, core):
    // PK=PUB#{pmid}, SK=CORE#{core_id}. The partition key is the publication, so
    // this block filters on the SK prefix (begins_with(SK, "CORE#")) — the only
    // block keyed off SK rather than PK.
    //
    // There is no DynamoDB catalog record for cores (cf. TAXONOMY# for topics), so
    // the `core` catalog is seeded from the version-controlled CORE_CATALOG mirror
    // of ReciterAI's config/core_dictionary.yaml, then publication_core.coreId is
    // FK-guarded against it — the same Block 1 → Block 2 shape used for topics.
    // Human claims live in the ADR-005 override layer (read-time precedence); the
    // engine only ever sets candidate/confirmed here.
    //
    // No-ops cleanly when the engine hasn't published any CORE# items yet (the
    // current pre-merge state): the scan returns zero rows and the block logs 0.

    // Seed the core catalog (upsert; tiny + deterministic — one row today).
    let coreRowsUpserted = 0;
    for (const c of CORE_CATALOG) {
      await db.write.core.upsert({
        where: { id: c.id },
        create: {
          id: c.id,
          name: c.name,
          facility: c.facility,
          source: CORE_CATALOG_SOURCE,
          refreshedAt: new Date(),
        },
        update: {
          name: c.name,
          facility: c.facility,
          source: CORE_CATALOG_SOURCE,
          refreshedAt: new Date(),
        },
      });
      coreRowsUpserted += 1;
    }
    const knownCores = await db.write.core.findMany({ select: { id: true } });
    const knownCoreIds = new Set(knownCores.map((c) => c.id));
    console.log(
      `core catalog upserts complete: ${coreRowsUpserted} rows (${knownCoreIds.size} known core ids).`,
    );

    console.log(`Scanning ${TABLE} for CORE# records (begins_with SK, paginated)...`);
    const coreItems = buckets.cores;
    console.log(`Found ${coreItems.length} CORE# records.`);

    // Map + write in one call: the per-record FK/field guards, the payload both
    // upsert halves derive from, and the batched (pmid, coreId) upsert all live
    // in ./publication-core-mapper.ts, where a test drives them against a
    // recording writer. Nothing of Block 6's write path is inlined here — a
    // statement between the mapping and the write is exactly how a column
    // silently stopped being written before.
    const coreMap = await projectPublicationCores(
      coreItems,
      { knownCoreIds, knownPmidSet },
      db.write,
      { log: (m) => console.log(m) },
    );
    const pubCoreRowsUpserted = coreMap.upserted;

    // ----- Block 6 keyed prune (#2601) ---------------------------------
    // The upsert loop only ADDS/updates pairs. When the engine re-scores a core
    // and DEMOTES a (pmid, coreId) to `below_threshold`, the mapper drops it
    // (skippedBelowThreshold above) so it falls out of the write set entirely —
    // and the stale row then sits in the owner's claim queue forever. 148 such
    // rows accumulated on core 14 and were being deleted by hand after every
    // re-score. Delete the existing keys absent from this run's write set, but
    // only when the write set clears the guardedReplace floor, so a partial or
    // truncated scan can never mass-delete (mirrors the Block 2 prune above).
    //
    // Safe for human review work: claims/rejections are NOT stored here. They
    // live in the ETL-immune `core_claim` table (ADR-005), which has no FK to
    // publication_core (so no cascade, no constraint failure), and every read
    // surface re-attaches a CLAIMED pair whose engine row is gone via its
    // manual-PMID-add path (lib/api/core-queue.ts, cores.ts,
    // publication-detail.ts). Delete-only, so it needs no transaction: a partial
    // prune is safe (the next run finishes it).
    const existingPubCoreKeys = await db.write.publicationCore.findMany({
      select: { pmid: true, coreId: true },
    });
    const corePrunePlan = planPublicationCorePrune(
      coreMap.writes,
      existingPubCoreKeys,
      await db.write.publicationCore.count(),
    );
    if (!corePrunePlan.prune) {
      console.warn(
        `publication_core prune SKIPPED -- ${corePrunePlan.reason}; likely a ` +
          "partial CORE# scan, retaining stale rows this run.",
      );
    } else if (corePrunePlan.held.length > 0 && corePrunePlan.stale.length === 0) {
      warnHeldCores(corePrunePlan.held);
      console.log("publication_core prune: no stale pairs.");
    } else if (corePrunePlan.stale.length === 0) {
      console.log("publication_core prune: no stale pairs.");
    } else {
      let corePruned = 0;
      const CORE_PRUNE_BATCH = 200;
      for (let i = 0; i < corePrunePlan.stale.length; i += CORE_PRUNE_BATCH) {
        const chunk = corePrunePlan.stale.slice(i, i + CORE_PRUNE_BATCH);
        const res = await db.write.publicationCore.deleteMany({
          where: { OR: chunk.map((k) => ({ pmid: k.pmid, coreId: k.coreId })) },
        });
        corePruned += res.count;
      }
      if (corePrunePlan.held.length > 0) warnHeldCores(corePrunePlan.held);
      console.log(`publication_core prune: removed ${corePruned} stale pair(s).`);
    }

    // ===================================================================
    // Block 6b: CORE#/STAFF_DICT → core.staff_count + core.staff_tracked_count
    // ===================================================================
    // ReciterAI publishes one item per core at PK=CORE#{core_id},
    // SK=STAFF_DICT carrying TWO counts taken from the facility dictionary:
    // `staff_count` (how many CWIDs its `staff:` key LISTS) and
    // `staff_tracked_count` (how many of those the co-author signal, signal 2,
    // can actually MATCH). The review queue renders both.
    //
    // Both, because the second is the one the signal runs on and it is
    // routinely smaller: pipeline_cores/signals.py `coauthorship_index` reads
    // the core's `tracked_staff_cwids`, not its `staff:` list, so a listed
    // staff member with no personIdentifier upstream is invisible to it. The
    // two counts differ on 9 of the 14 live cores, and three of those list
    // staff while tracking none. Landing only `staff_count` would let the
    // queue tell an owner "the co-author signal draws on N core staff" for a
    // core where it cannot fire at all.
    //
    // COUNTS ONLY, by contract. The roster itself stays in the dictionary:
    // the consumer renders two integers, so mirroring staff CWIDs into MySQL
    // would be PII surface bought for nothing.
    //
    // Note the direction, which the SK suffix marks. STAFF_DICT is
    // dictionary-sourced, ReciterAI → SPS. The sibling (CORE#{core_id},
    // CLIENTS) item runs the OTHER way — SPS writes it
    // (lib/cores/client-writeback.ts), the engine reads it — and the bare
    // (CORE#{core_id}, STAFF) key is reserved for a future SPS-curated staff
    // list that would run that way too. This block must never touch either;
    // ./partition.ts keeps all three apart on the exact SK.
    //
    // ABSENT IS NOT ZERO. `update` (not `upsert`, and not a blanket
    // updateMany-to-0 first) on ONLY the cores this run actually saw: a core
    // with no STAFF_DICT item keeps whatever counts it already had, and both
    // columns stay NULL for a core the engine has never published. A
    // fail-soft read on a path that WRITES is a wipe, and a nightly that
    // zeroed every core the moment the producer went quiet would be exactly
    // that. `staff_count: 0` in a present item IS written, because "the
    // dictionary lists no staff for this core" is real, useful review state.
    // The two counts are written together or not at all — see the mapper.
    const coreStaffItems = buckets.coreStaff;
    console.log(`Found ${coreStaffItems.length} CORE#/STAFF_DICT record(s).`);
    const staffMap = buildCoreStaffWrites(coreStaffItems, { knownCoreIds });
    console.log(
      `core staff counts candidates: ${staffMap.writes.length} (skipped: ` +
        `${staffMap.skippedMissingCore} unresolvable core id, ` +
        `${staffMap.skippedUnknownCore} unknown core, ` +
        `${staffMap.skippedMissingCount} absent/invalid staff_count, ` +
        `${staffMap.skippedMissingTracked} absent/invalid staff_tracked_count, ` +
        `${staffMap.skippedIncoherent} tracked > listed).`,
    );
    let coreStaffRowsUpdated = 0;
    for (const w of staffMap.writes) {
      await db.write.core.update({
        where: { id: w.coreId },
        data: { staffCount: w.staffCount, staffTrackedCount: w.staffTrackedCount },
      });
      coreStaffRowsUpdated += 1;
    }
    console.log(
      `core staff count updates complete: ${coreStaffRowsUpdated} core(s) ` +
        `(${knownCoreIds.size - coreStaffRowsUpdated} left untouched — no STAFF_DICT item this run).`,
    );

    // ===================================================================
    // Block 7: GRANT# → opportunity  (GrantRecs Phase 2)
    // ===================================================================
    // ReciterAI's pipeline_grants engine emits one GRANT# item per funding
    // OPPORTUNITY (not an awarded grant). Project them into the `opportunity`
    // table (idempotent upsert keyed on opportunity_id, then a guarded removal
    // of rows whose GRANT# item is gone); the
    // `scholars-opportunities` OpenSearch index is rebuilt from these rows by
    // the search-index step. Pure map + paged scan live in
    // ./grant-opportunity-etl.ts + ./grant-opportunity-mapper.ts.
    console.log(`Scanning ${TABLE} for GRANT# records (paginated)...`);
    const grantResult = await projectGrantOpportunities(ddb, db.write, {
      table: TABLE,
      log: (m) => console.log(`  ${m}`),
    });
    const opportunityRowsUpserted = grantResult.upserted;

    // Named use of the funding list, and who was sent what, is kept 24 months.
    const useCutoff = new Date();
    useCutoff.setMonth(useCutoff.getMonth() - 24);
    await db.write.fundingListEvent.deleteMany({ where: { createdAt: { lt: useCutoff } } });
    await db.write.fundingSent.deleteMany({ where: { sentAt: { lt: useCutoff } } });

    // Phase 0a — opportunity corpus freshness. A "successful" Block 7 says
    // nothing about the corpus being alive UPSTREAM: the projection happily
    // re-upserts whatever GRANT# holds, so a frozen upstream corpus kept
    // "succeeding" nightly for 6+ weeks with no alarm. Emit the per-source
    // MAX(ingested_at) ages to CloudWatch right after the projection; the
    // etl-stack alarm on SPS/ETL OpportunityCorpusIngestAgeDays does the
    // paging. SCHOLARS_ENV-gated and fail-soft inside the helper — a metric
    // hiccup must never fail or delay the nightly.
    await emitOpportunityCorpusFreshnessMetric(db.write, {
      log: (m) => console.log(`  ${m}`),
    });

    // ===================================================================
    // Block 10: AREASIGNAL# -> area_signal_text + area_signal_topic
    // ===================================================================
    // Grant and trial TEXTS that etl/area-signal-inputs queued and ReciterAI
    // scored into research areas; lib/api/topics.ts joins them back through
    // grant/clinical_trial.area_text_key to re-rank a topic's scholars. See
    // ./area-signal-mapper.ts for the item shape and the guards.
    //
    // Fail-soft ON PURPOSE: these rows only re-order scholars who already rank
    // on their papers, behind TOPIC_RANK_AREA_SIGNALS, so a failure here must
    // not page or stop the nightly (this step is abort-tier). It is safe to be:
    // the writes are upserts and per-text replaces, and the prune is gated on
    // the guardedReplace floor, so a failed or truncated pass leaves yesterday's
    // rows in place rather than an empty table. Loud, so it is not a silent gap.
    let areaSignalTextsUpserted = 0;
    try {
      const areaMap = buildAreaSignalWrites(buckets.areaSignals, knownTopicIds);
      console.log(
        `Found ${buckets.areaSignals.length} AREASIGNAL# record(s): ${areaMap.texts.length} text(s), ` +
          `${areaMap.topics.length} area score(s), ${areaMap.withPrimarySubarea} with a primary subarea, ${areaMap.withStage} with a translational stage (skipped: ${areaMap.skippedBadKey} malformed key, ` +
          `${areaMap.skippedUnknownTopic} unknown topic, ${areaMap.skippedBadScore} bad score, ${areaMap.skippedBadStage} unrecognized stage).`,
      );
      const area = await projectAreaSignals(areaMap, db.write);
      areaSignalTextsUpserted = area.texts;
      if (area.pruneSkipped) {
        console.warn(
          `area_signal_text prune SKIPPED -- ${area.pruneSkipped}; likely a partial ` +
            "AREASIGNAL# scan or a producer that stopped publishing, retaining rows this run.",
        );
      }
      console.log(
        `area signals: ${area.texts} text(s), ${area.topics} area row(s), ${area.pruned} stale text(s) pruned.`,
      );
    } catch (err) {
      console.error(
        "AREASIGNAL# projection FAILED (yesterday's area_signal rows retained; the " +
          "next run retries): " +
          (err instanceof Error ? err.message : String(err)),
      );
    }

    // ===================================================================
    // Block 8: STAGE# -> etl_run  (ReciterAI PRODUCER liveness)
    // ===================================================================
    // Mirrors the engine's own stage ledger into `etl_run` so /edit/etl-status
    // grades the PRODUCER as well as this loader. See ./producer-run-mapper.ts
    // for why that distinction matters and for the ledger's four sharp edges.
    //
    // Fail-soft ON PURPOSE, and safe to be: this block only ever INSERTS rows
    // that do not exist yet, so a failure loses nothing — the next nightly reads
    // `since` from the table and backfills whatever this run missed. That makes
    // it the rare degrade-instead-of-throw that does not turn a blip into an
    // outage, and it keeps an auxiliary liveness signal from failing a nightly
    // whose real job is the projection above. Loud, because a permanently
    // failing mirror would otherwise be exactly the silent gap it exists to
    // detect.
    try {
      const producerSources = [
        ...new Set([
          ...Object.values(PRODUCER_STAGES),
          ...Object.values(DRIFT_SOURCES),
          CORES_SOURCE,
          GRANTS_SOURCE,
        ]),
      ];
      const seen = await db.write.etlRun.groupBy({
        by: ["source"],
        where: { source: { in: producerSources } },
        _max: { startedAt: true },
      });
      const since = new Map(seen.map((r) => [r.source, r._max.startedAt]));
      // Tier C — cores' FALLBACK signal, the age of its own output, for the
      // passes where the ledger has no `cores_run` row to offer (every pass,
      // until ReciterAI's own change deploys). Free: buckets.cores is in hand.
      const coresAt = latestCoreScoredAt(buckets.cores);

      // Tier B — grants keeps no run record either, but it publishes a manifest.
      // Fail-soft on its own: a manifest we cannot read must not cost us the
      // five signals above, and the next nightly retries. parseManifestGenerated
      // At returns null (so: no row) on an absent, malformed or FUTURE stamp.
      let grantsAt: Date | null = null;
      let grantsRunStartedAt: Date | null = null;
      try {
        const body = await new S3Client({ region: REGION }).send(
          new GetObjectCommand({ Bucket: ARTIFACTS_BUCKET, Key: GRANTS_MANIFEST_KEY }),
        );
        const manifest = JSON.parse(await body.Body!.transformToString()) as {
          generated_at?: string;
          run_started_at?: string;
        };
        grantsAt = parseManifestGeneratedAt(manifest.generated_at, Date.now());
        grantsRunStartedAt = parseManifestGeneratedAt(manifest.run_started_at, Date.now());
        if (grantsAt === null) {
          console.warn(
            `ReciterAI grants manifest carries no usable generated_at (${String(manifest.generated_at)}) -- no liveness row written`,
          );
        }
      } catch (err) {
        console.warn(
          `ReciterAI grants manifest unreadable (no liveness row this run): ` +
            (err instanceof Error ? err.message : String(err)),
        );
      }

      // The ledger first, then the output-age tier BEHIND it. Cores is the one
      // job both halves can speak for -- `cores_run` and `latestCoreScoredAt`
      // resolve to the same source -- so buildCoresRecencyWrite drops the
      // output-age row once the ledger carries a cores run record at all. Two
      // rows for one run would double-count, and the output-age row would keep
      // the watermark moving even on a night the run died. It is keyed on the
      // SCANNED rows rather than on this pass's writes for the reason set out
      // there: an already-mirrored ledger row produces no write, which a
      // write-keyed guard would misread as "no ledger".
      const producerWrites = [
        ...buildProducerRunWrites(buckets.producerRuns, since),
        ...buildDriftRunWrites(buckets.driftDays, since),
        ...buildCoresRecencyWrite(buckets.producerRuns, coresAt, since),
        ...buildRecencyWrite(GRANTS_SOURCE, grantsAt, since, grantsRunStartedAt),
      ];
      if (producerWrites.length > 0) {
        await db.write.etlRun.createMany({ data: producerWrites });
      }
      const unseen = producerSources.filter((src) => !since.has(src));
      console.log(
        `ReciterAI producer runs: mirrored ${producerWrites.length} new run(s) across ` +
          `${new Set(producerWrites.map((w) => w.source)).size} stage(s)` +
          (unseen.length > 0 ? ` (first mirror for: ${unseen.join(", ")})` : ""),
      );
    } catch (err) {
      console.error(
        "ReciterAI producer-run mirror FAILED (projection unaffected; the next run " +
          "backfills what this one missed): " +
          (err instanceof Error ? err.message : String(err)),
      );
    }

    // ===================================================================
    // Bookkeeping
    // ===================================================================
    const totalRowsProcessed =
      topicRowsUpserted +
      pubTopicRowsUpserted +
      rows.length +
      impactRowsUpserted +
      scholarToolRowsInserted +
      opportunityRowsUpserted +
      coreRowsUpserted +
      pubCoreRowsUpserted +
      coreStaffRowsUpdated +
      areaSignalTextsUpserted;
    await db.write.etlRun.update({
      where: { id: run.id },
      data: { status: "success", completedAt: new Date(), rowsProcessed: totalRowsProcessed },
    });

    // #118 — topic edges are rebuilt; close the reciter→dynamodb consistency
    // window so the profile placeholder clears. A failed run (catch below)
    // deliberately leaves it open for the 30-minute auto-expiry.
    await clearTopicRebuildWindow();

    const elapsed = Math.round((Date.now() - start) / 1000);
    console.log(
      `DynamoDB ETL complete in ${elapsed}s: topic=${topicRowsUpserted}, publication_topic=${pubTopicRowsUpserted}, topic_assignment=${rows.length}, publication_impact=${impactRowsUpserted}, opportunity=${opportunityRowsUpserted}, core=${coreRowsUpserted}, publication_core=${pubCoreRowsUpserted}, core_staff_counts=${coreStaffRowsUpdated}, area_signal_text=${areaSignalTextsUpserted}`,
    );
  } catch (err) {
    await db.write.etlRun.update({
      where: { id: run.id },
      data: {
        status: "failed",
        completedAt: new Date(),
        errorMessage: err instanceof Error ? err.message : String(err),
      },
    });
    throw err;
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(disconnect);
