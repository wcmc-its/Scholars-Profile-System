/**
 * Build the OpenSearch people + publications indices from MySQL.
 *
 * In production this lives behind EventBridge, fired after the daily ETL chain
 * completes (decision #5 chain order: ED → ASMS → InfoEd → ReCiter → COI →
 * search-index). For the prototype, run on demand via `npm run search:index`.
 *
 * Key indexing decisions (spec lines 156-177):
 *   - Per-field boosts apply at QUERY time (multi_match), not at index time.
 *   - Authorship-weighted contributions (×1.0 / ×0.4 / ×0.1) apply at INDEX
 *     time via term repetition into the publication_titles and
 *     publication_mesh fields. We use the integer ratio 10:4:1.
 *   - Minimum-evidence threshold for MeSH terms: term contributes only if it
 *     appears in ≥2 of a scholar's publications OR in ≥1 first/last-author
 *     publication. Filters BEFORE emission.
 *   - Sparse-profile filter (spec line 196): scholars below the completeness
 *     threshold are still indexed (so name searches find them) but flagged
 *     `isComplete: false`. The query layer applies the filter for default
 *     browse-style searches.
 *   - Soft-deleted and suppressed scholars are NOT indexed (decision #4).
 *
 * Phase 4b C2 — the document shapes, the Prisma fetch constants, and the
 * pure helpers they depend on live in `lib/search-index-docs.ts`, shared
 * with the C5 suppression fast-path. This file owns the orchestration —
 * DB pagination, bulk writes, smoke assertions — and consults the builders
 * for the actual `_source` shape.
 */
import { disconnect, prisma } from "../../lib/db";
import { assertSourceVolume } from "../../lib/etl-guard";
import { withEtlRun } from "../../lib/etl-run";
import {
  loadAllGrantSuppressions,
  loadAllPublicationSuppressions,
} from "@/lib/api/manual-layer";
import { loadPeopleIndexGate } from "@/lib/api/methods-overlay";
import { extractMeshUisFromText } from "@/lib/api/search-taxonomy";
import {
  GRANT_INDEX_SELECT,
  GRANT_INDEX_WHERE,
  groupGrantsByProject,
  projectFromRows,
} from "@/lib/funding-projection";
import { isPubliclyDisplayed } from "@/lib/eligibility";
import {
  FUNDING_INDEX,
  OPPORTUNITIES_INDEX,
  OPPORTUNITY_INDEX_WHERE,
  PEOPLE_INDEX,
  PUBLICATIONS_INDEX,
  TRIALS_INDEX,
  buildOpportunityDoc,
  fundingIndexMapping,
  opportunitiesIndexMapping,
  peopleIndexMapping,
  publicationsIndexMapping,
  searchClient,
  trialsIndexMapping,
  type OpportunityIndexRow,
} from "@/lib/search";
import {
  PEOPLE_INDEX_SELECT,
  PEOPLE_INDEX_WHERE,
  PUBLICATION_INDEX_INCLUDE,
  PUBLICATION_INDEX_WHERE,
  buildPeopleDoc,
  buildPublicationDoc,
  isRequireDisplayableAuthorEnabled,
  computePubCountBuckets,
  loadEsiEligibilityByCwid,
  loadFundingVisibility,
  loadMeshAncestorContext,
  loadOverviewOverrides,
} from "@/lib/search-index-docs";
import { isRetryableBulkStatus, resolveBulkConfig } from "@/lib/search-index-bulk";
import { rebuildAliasedIndex } from "./alias-swap";
import { loadTrialDocs, loadTrialEvidenceByCwid } from "@/lib/search-trial-evidence";

// #1413 — people-doc builds per batch. Each buildPeopleDoc issues ~6 serial
// sidecar queries on the shared Prisma client, so 8 concurrent builds keeps
// peak in-flight queries at 8 — inside the ETL task's connection pool.
const PEOPLE_BUILD_CONCURRENCY = 8;

// Rebuilds happen via the alias-swap pattern (B18, #117) -- see
// `./alias-swap.ts`. The three exported names in `lib/search.ts`
// (`scholars-people`, `scholars-publications`, `scholars-funding`) are
// aliases pointing at concrete versioned indices (`-v{N}`); each rebuild
// creates the next version, fills it, then atomically repoints the alias
// in a single OpenSearch `_aliases` call. Reads against the alias name
// transition between versions without a zero-result window.

// #485 — bulk-index one request body with retry/backoff on 429. The first real
// `search:index` run revealed two problems with the original
// `client.bulk({ refresh: true, body })` per-chunk pattern: (1) a synchronous
// refresh after every 500-doc chunk is needlessly expensive, and (2) on a small
// single-node domain it (plus AWS's throttling of burstable instance types)
// returns 429 "Too Many Requests" with no recovery, aborting the whole build.
// This helper drops the per-chunk refresh (callers refresh once at the end) and
// retries the chunk with exponential backoff on a 429 — whether the throttle
// surfaces as a thrown transport error or as per-item `status: 429`. Index ops
// carry explicit `_id`s, so re-sending a chunk is idempotent.
async function bulkIndex(
  client: ReturnType<typeof searchClient>,
  body: Record<string, unknown>[],
  label: string,
  maxAttempts = resolveBulkConfig().maxAttempts,
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    const backoff = () =>
      new Promise((r) => setTimeout(r, Math.min(30_000, 500 * 2 ** attempt)));
    let resp;
    try {
      resp = await client.bulk({ body });
    } catch (err) {
      const status =
        (err as { meta?: { statusCode?: number } })?.meta?.statusCode ??
        (err as { statusCode?: number })?.statusCode;
      // #626 — retry the throttle (429) AND the gateway/unavailable family
      // (502/503/504) a small overwhelmed node returns through its ELB, instead
      // of aborting the whole rebuild on the first hiccup. Chunks are idempotent
      // (explicit `_id`s), so re-sending after a backoff is safe.
      if (isRetryableBulkStatus(status) && attempt < maxAttempts) {
        console.log(
          `  ...retryable ${status} on ${label} bulk; backing off (attempt ${attempt + 1}/${maxAttempts})`,
        );
        await backoff();
        continue;
      }
      throw err;
    }
    if (resp.body.errors) {
      const items = resp.body.items as Array<{
        index?: { status?: number; error?: unknown };
      }>;
      const hardError = items.find(
        (it) => it.index?.error && !isRetryableBulkStatus(it.index?.status),
      );
      if (hardError) {
        throw new Error(
          `${label} bulk indexing had errors: ${JSON.stringify(hardError, null, 2)}`,
        );
      }
      // Only retryable (429) per-item statuses remain — retry the whole
      // (idempotent) chunk.
      if (attempt < maxAttempts) {
        console.log(
          `  ...retryable (per-item) on ${label} bulk; backing off (attempt ${attempt + 1}/${maxAttempts})`,
        );
        await backoff();
        continue;
      }
      throw new Error(
        `${label} bulk indexing throttled after ${maxAttempts} retries`,
      );
    }
    return;
  }
}

// #485 — byte-aware bulk chunking. The fixed CHUNK=500 ignored doc size: 500
// people docs (each repeats publication titles + MeSH terms for query-time
// weighting) exceed OpenSearch's 10 MB http.max_content_length -> 413 Request
// size exceeded. Accumulate action+doc pairs until the body approaches a byte
// budget (or a doc cap), flushing each chunk through bulkIndex (429 retry).
async function bulkIndexDocs(
  client: ReturnType<typeof searchClient>,
  concreteIndex: string,
  items: Array<{ id: string; doc: Record<string, unknown> }>,
  label: string,
): Promise<void> {
  // #626 — tunable, gentler-by-default chunking + inter-chunk pacing so a small
  // node can keep up; every knob is env-overridable for a well-sized prod domain.
  const { maxBytes, maxDocs, pauseMs, maxAttempts } = resolveBulkConfig();
  let body: Record<string, unknown>[] = [];
  let bytes = 0;
  const flush = async () => {
    if (body.length === 0) return;
    await bulkIndex(client, body, label, maxAttempts);
    body = [];
    bytes = 0;
    // Breathe between chunks so the node can flush its write queue before the
    // next burst — the back-to-back original toppled a t3.small (#626).
    if (pauseMs > 0) await new Promise((r) => setTimeout(r, pauseMs));
  };
  for (const { id, doc } of items) {
    // ~120 bytes covers the action line ({"index":{"_index":...,"_id":...}}).
    const docBytes = JSON.stringify(doc).length + 120;
    if (body.length > 0 && (bytes + docBytes > maxBytes || body.length / 2 >= maxDocs)) {
      await flush();
    }
    body.push({ index: { _index: concreteIndex, _id: id } });
    body.push(doc);
    bytes += docBytes;
  }
  await flush();
}

async function indexPeople(concreteIndex: string) {
  const client = searchClient();
  // Phase 4b C4 — load the active publication-suppression set once per run
  // (same contract as the indexPublications load — see comment there).
  const sup = await loadAllPublicationSuppressions(prisma);
  // #824 §4c — load the method-family overlay gate once per run with
  // `forceSensitive: true`: the people index is a PUBLIC surface, so it always
  // excludes #800-suppressed AND #801-sensitive families regardless of the
  // runtime sensitivity flag. Passed to every `buildPeopleDoc` below.
  const gate = await loadPeopleIndexGate();
  // D-exact (search reason-from-doc) — load the MeSH ancestor context ONCE per
  // build (one whole-table read of `mesh_descriptor.tree_numbers`) and pass it to
  // every `buildPeopleDoc` so each doc carries `meshSubtreeCounts`. The rebuild IS
  // the backfill (full rebuild + atomic alias swap). Always loaded: the field is
  // OMIT-on-empty and served behind a flag, so emitting it on every rebuild is safe.
  const meshAncestors = await loadMeshAncestorContext(prisma);
  // #2113 — bulk-load the `overview` field_override read-merge ONCE per
  // build (mirroring the `gate` / `meshAncestors` loads above) and pass it
  // to every `buildPeopleDoc`, so a cleared bio (an override row with value
  // `""`) is honored in the index instead of the raw ETL column staying
  // indexed forever.
  const overviewOverrides = await loadOverviewOverrides(prisma);
  // #2300 — bulk-load "Early Stage Investigator" eligibility ONCE per build
  // (mirroring the `gate` / `meshAncestors` / `overviewOverrides` loads
  // above) and pass it to every `buildPeopleDoc`. Deliberately a SEPARATE
  // query from `PEOPLE_INDEX_SELECT`'s `grants` relation below — the
  // hasActiveGrants / activePiGrantCount signals built from that relation
  // drop `source = "RePORTER"` rows in memory (#2239); ESI
  // eligibility needs the scholar's FULL unfiltered grant history (see
  // `loadEsiEligibilityByCwid`'s doc comment in `lib/search-index-docs.ts`).
  const esiEligibleByCwid = await loadEsiEligibilityByCwid(prisma);
  const trialEvidenceByCwid = await loadTrialEvidenceByCwid(prisma);
  // #2081 — the funding index's grant-suppression set, so `piRoleEver` drops
  // the same suppressed rows the Funding tab's PI chips do.
  const suppressedGrants = await loadAllGrantSuppressions(prisma);
  // #2239 — grant suppressions + `hideFunding` overrides, once per build, so
  // each doc's `grantCount` counts the rows the profile Funding section lists.
  const fundingVisibility = await loadFundingVisibility(prisma);
  const scholars = await prisma.scholar.findMany({
    where: PEOPLE_INDEX_WHERE,
    select: PEOPLE_INDEX_SELECT,
  });

  // Phase 4b C2 alignment — `buildPeopleDoc` now queries each scholar's
  // `centerMembership` rows itself via the passed-in client (D4b.3 sidecar
  // model). The prior whole-table `centerCodesByCwid` preload is dropped:
  // the batch trades one preload for N small indexed queries (one per
  // scholar) in exchange for the fast-path getting the one-cwid variant
  // naturally and for `buildPeopleDoc`'s extra-data surface being fully
  // closed-over by `(s, client, sup)`.
  // #536 — hidden identity classes (doctoral students) never enter the people
  // index, so they don't surface on the people tab or in autocomplete. Filtered
  // before buildPeopleDoc to avoid the per-scholar centerMembership query.
  const eligible = scholars.filter((s) => isPubliclyDisplayed(s.roleCategory));
  // #1413 — buildPeopleDoc's ~6 sidecar queries ran one scholar at a time:
  // ~50k+ serial Prisma round trips per rebuild. Batch them with bounded
  // concurrency (the etl/reciter-rcr idiom: Promise.all within a batch,
  // batches sequential) so rebuild wall-time stops gating reindex-then-flip
  // deploy windows. In-batch order is positional, so doc order — and the
  // golden output — is identical to the serial loop.
  // ponytail: batches convoy on their slowest member; a worker pool
  // (etl/headshot) is the upgrade if the batch tail ever matters.
  const docs: Array<{ cwid: string; doc: Record<string, unknown> }> = [];
  for (let i = 0; i < eligible.length; i += PEOPLE_BUILD_CONCURRENCY) {
    const batch = eligible.slice(i, i + PEOPLE_BUILD_CONCURRENCY);
    // #824 §4c — pass the public overlay gate so `buildPeopleDoc` emits the
    // `methodFamily` rollup (suppressed + sensitive families always excluded).
    const built = await Promise.all(
      batch.map((s) =>
        buildPeopleDoc(
          s,
          prisma,
          sup,
          gate,
          meshAncestors,
          overviewOverrides,
          esiEligibleByCwid,
          trialEvidenceByCwid,
          suppressedGrants,
          fundingVisibility,
        ),
      ),
    );
    built.forEach((doc, j) => {
      if (doc !== null) docs.push({ cwid: batch[j].cwid, doc });
    });
  }

  if (docs.length === 0) return 0;

  // #254 §10 — second pass: stamp `pubCountBucket` (autocomplete §6 primary
  // tiebreak) from the GLOBAL quartile of authored-pub count. `buildPeopleDoc`
  // can't set it per-doc (it can't see the distribution), so we classify here
  // over the fully materialized `docs[]` — one in-memory sort, no extra query.
  const { bucketOf } = computePubCountBuckets(
    docs.map(({ doc }) => (doc.publicationCount as number) ?? 0),
  );
  for (const { doc } of docs) {
    doc.pubCountBucket = bucketOf((doc.publicationCount as number) ?? 0);
  }

  // Byte-aware bulk chunking (#485) to stay under the 10 MB request limit.
  await bulkIndexDocs(
    client,
    concreteIndex,
    docs.map(({ cwid, doc }) => ({ id: cwid, doc })),
    "People",
  );
  console.log(`  ...indexed ${docs.length} people`);
  // #485 — refresh once after the full load (was per-chunk refresh:true).
  await client.indices.refresh({ index: concreteIndex });
  return docs.length;
}

async function indexPublications(concreteIndex: string) {
  const client = searchClient();
  // Phase 4b C3 — load the active publication-suppression set once per run.
  // `loadAllPublicationSuppressions` is whole-table by contract
  // (lib/api/manual-layer.ts); the build is a single batch over the corpus
  // with no per-request staleness concern, so reading the whole `suppression`
  // table here is correct — and explicitly fenced from the per-request path.
  const sup = await loadAllPublicationSuppressions(prisma);
  const PUB_PAGE = 2000;
  let cursor: string | undefined;
  let totalIndexed = 0;

  for (;;) {
    // Only publications that have at least one ACTIVE WCM author with a
    // confirmed authorship — matches the spec's authorship-confirmation
    // logic. The publicationType filter (Retraction / Erratum exclusion,
    // issue #63) is in PUBLICATION_INDEX_WHERE; the include shape (authors
    // + publicationTopics) is in PUBLICATION_INDEX_INCLUDE.
    const pubs = await prisma.publication.findMany({
      take: PUB_PAGE,
      ...(cursor ? { skip: 1, cursor: { pmid: cursor } } : {}),
      orderBy: { pmid: "asc" },
      where: PUBLICATION_INDEX_WHERE,
      include: PUBLICATION_INDEX_INCLUDE,
    });

    if (pubs.length === 0) break;
    cursor = pubs[pubs.length - 1].pmid;

    // #718 — read once per page; gates exclusion of pubs with no displayable
    // WCM author (default off → unchanged unless the operator flips it).
    const requireDisplayableAuthor = isRequireDisplayableAuthorEnabled();
    const docs: Array<{ pmid: string; doc: Record<string, unknown> }> = [];
    for (const p of pubs) {
      const doc = buildPublicationDoc(p, sup, { requireDisplayableAuthor });
      if (doc !== null) docs.push({ pmid: p.pmid, doc });
    }

    if (docs.length === 0) {
      if (pubs.length < PUB_PAGE) break;
      continue;
    }

    // Byte-aware bulk chunking (#485) within this page.
    await bulkIndexDocs(
      client,
      concreteIndex,
      docs.map(({ pmid, doc }) => ({ id: pmid, doc })),
      "Publications",
    );
    totalIndexed += docs.length;
    console.log(`  ...indexed ${totalIndexed} publications so far`);
    if (pubs.length < PUB_PAGE) break;
  }
  // #485 — refresh once after the full load (was per-chunk refresh:true).
  await client.indices.refresh({ index: concreteIndex });
  return totalIndexed;
}

async function indexFunding(concreteIndex: string) {
  const client = searchClient();
  // #160 — active grant suppressions (whole-table batch load). A suppressed
  // grant row is one investigator's role; dropping it here removes that person
  // from the project's people / wcmInvestigatorCwids projection, and a project
  // with no surviving rows never forms a group below (-> dark, never indexed).
  const suppressedGrants = await loadAllGrantSuppressions(prisma);
  const rows = await prisma.grant.findMany({
    where: GRANT_INDEX_WHERE,
    select: GRANT_INDEX_SELECT,
  });

  // Group by funding project (coreProjectNum ?? Account_Number), dropping
  // suppressed roles. The grouping is shared with the suppression fast-path
  // (lib/edit/search-suppression.ts) so both compute the funding doc `_id`
  // identically — see groupGrantsByProject.
  const byProject = groupGrantsByProject(rows, suppressedGrants);

  const docs: Array<{ projectId: string; doc: Record<string, unknown> }> = [];
  for (const [key, projectRows] of byProject.entries()) {
    const doc = projectFromRows(projectRows);
    if (!doc) continue;
    // Override projectId to the grouping key so the OpenSearch _id stays
    // stable across re-indexes even when the order of merged
    // Account_Numbers under one coreProjectNum changes.
    doc.projectId = key;
    docs.push({ projectId: key, doc: doc as unknown as Record<string, unknown> });
  }

  if (docs.length === 0) return 0;

  // Byte-aware bulk chunking (#485) to stay under the 10 MB request limit.
  await bulkIndexDocs(
    client,
    concreteIndex,
    docs.map(({ projectId, doc }) => ({ id: projectId, doc })),
    "Funding",
  );
  console.log(`  ...indexed ${docs.length} funding projects`);
  // #485 — refresh once after the full load (was per-chunk refresh:true).
  await client.indices.refresh({ index: concreteIndex });
  return docs.length;
}

async function indexTrials(concreteIndex: string) {
  const client = searchClient();
  const docs = await loadTrialDocs(prisma);
  if (docs.length === 0) return 0;
  await bulkIndexDocs(
    client,
    concreteIndex,
    docs.map((doc) => ({ id: doc.trialId, doc: doc as unknown as Record<string, unknown> })),
    "Trials",
  );
  console.log(`  ...indexed ${docs.length} clinical trials`);
  await client.indices.refresh({ index: concreteIndex });
  return docs.length;
}

/** Trials index smoke: non-empty, and MeSH resolution survived (see loadTrialDocs). */
async function assertTrialsIndexHealth(
  client: ReturnType<typeof searchClient>,
  index: string,
): Promise<void> {
  const total = await client.count({ index });
  if (total.body.count === 0) throw new Error("[smoke] scholars-trials index is empty after indexTrials()");
  const withMesh = await client.count({ index, body: { query: { exists: { field: "meshDescriptorUi" } } } });
  if (withMesh.body.count === 0) {
    throw new Error(`[smoke] scholars-trials: 0/${total.body.count} docs carry meshDescriptorUi`);
  }
  console.log(`[smoke] scholars-trials: ${withMesh.body.count}/${total.body.count} docs carry meshDescriptorUi`);
}

type SourceType = "people" | "publications" | "funding" | "opportunities" | "trials";

function parseSelected(argv: string[]): Set<SourceType> {
  const all: SourceType[] = ["people", "publications", "funding", "opportunities", "trials"];
  const flagMap: Record<string, SourceType> = {
    "--people-only": "people",
    "--publications-only": "publications",
    "--funding-only": "funding",
    "--opportunities-only": "opportunities",
    "--trials-only": "trials",
  };
  const selected = new Set<SourceType>();
  for (const arg of argv) {
    if (arg in flagMap) selected.add(flagMap[arg]);
    else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: tsx etl/search-index/index.ts [--people-only] [--publications-only] [--funding-only] [--opportunities-only] [--trials-only]\n" +
          "  Flags are additive; pass none to (re)index all three sources.\n" +
          "  Each selected source has its index dropped and recreated; unselected indices are left alone.",
      );
      process.exit(0);
    } else {
      console.error(`Unknown flag: ${arg}`);
      process.exit(2);
    }
  }
  if (selected.size === 0) for (const s of all) selected.add(s);
  return selected;
}

/**
 * Issue #275 — post-indexing smoke assertions.
 *
 * These run after each selected source finishes bulk-loading. The bar is
 * "would this have caught the all-empty-meshTerms regression that shipped
 * silently in #278?" — not full data validation. Each assertion is a
 * single count query against OpenSearch (cheap, ~ms), and each one names
 * a specific invariant that, if it fails, points the operator at the
 * code path that broke it.
 *
 * Strict failure: any assertion that fails throws. The ETL exits non-zero
 * and a downstream EventBridge alarm fires. Soft warnings (e.g. coverage
 * below an expected band) are stderr-only and DO NOT fail the run; a hard
 * failure should always mean "the index is unusable" so on-call doesn't
 * learn to ignore the alarm.
 */
async function assertPeopleIndexHealth(
  client: ReturnType<typeof searchClient>,
  index: string,
): Promise<void> {
  const total = await client.count({ index });
  if (total.body.count === 0) {
    throw new Error("[smoke] scholars-people index is empty after indexPeople()");
  }

  // publicationMesh is the people-side rollup of joined Publication.meshTerms.
  // Pre-#278 it was always "" across every doc because extractMeshLabels
  // didn't exist; the {ui,label} object rows were dropped before join.
  // We probe with a `match_phrase` against a content descriptor that's
  // dense in this corpus — "Neoplasms" parallels the publications-side
  // smoke below — instead of negating an empty term query, which doesn't
  // behave as expected on analyzed text fields (a `term: {field: ""}`
  // clause matches nothing, so the must_not would mark every doc as a
  // hit). MeSH check-tags (Humans, Male, Female, Adult, ...) are filtered
  // upstream by ReciterDB and don't appear in this field — see #292.
  const withMesh = await client.count({
    index,
    body: { query: { match_phrase: { publicationMesh: "Neoplasms" } } },
  });
  if (withMesh.body.count === 0) {
    throw new Error(
      "[smoke] scholars-people: no scholar's publicationMesh contains \"Neoplasms\" — extractMeshLabels regression suspected (see #278)",
    );
  }

  // Issue #310 — publicationMeshUi is the descriptor-UI rollup the v3
  // topic-shape attribution boost filters on. Same silent-regression class as
  // the publications-side meshDescriptorUi smoke: a change to the JSON column
  // shape (or to extractMeshDescriptorUis) could zero it out on every doc.
  // Probe D001943 (Breast Neoplasms), the densest content descriptor in the
  // WCM corpus — many scholars clear the min-evidence threshold on it. `term`
  // (keyword) here, unlike the analyzed-text match_phrase above.
  const withMeshUi = await client.count({
    index,
    body: { query: { term: { publicationMeshUi: "D001943" } } },
  });
  if (withMeshUi.body.count === 0) {
    throw new Error(
      "[smoke] scholars-people: no scholar carries publicationMeshUi = \"D001943\" — " +
        "extractMeshDescriptorUis rollup regression suspected (see #310 / SPEC §6.1.3)",
    );
  }
}

async function assertPublicationsIndexHealth(
  client: ReturnType<typeof searchClient>,
  index: string,
): Promise<void> {
  const total = await client.count({ index });
  if (total.body.count === 0) {
    throw new Error("[smoke] scholars-publications index is empty after indexPublications()");
  }

  // "Neoplasms" is the most heavily-tagged MeSH descriptor in any
  // biomedical corpus we'd ever load. Zero hits means the indexer dropped
  // the meshTerms field on every doc — the exact silent-regression mode
  // from #278.
  const meshHit = await client.count({
    index,
    body: { query: { match_phrase: { meshTerms: "Neoplasms" } } },
  });
  if (meshHit.body.count === 0) {
    throw new Error(
      `[smoke] scholars-publications: match_phrase: meshTerms = "Neoplasms" returned 0 ` +
        `across ${total.body.count} docs — meshTerms regression suspected (see #278)`,
    );
  }

  // Issue #259 — MeSH defaults rebalance. The same regression class as #278
  // applies to the UI extractor: a future code change to the JSON column shape
  // (or to `extractMeshDescriptorUis`) could silently zero out the new field
  // on every doc. Smoke against D001943 (Breast Neoplasms), the densest
  // content descriptor in the WCM corpus (~4.5k indexed pubs). The earlier
  // smoke targeted D006801 ("Humans") assuming PubMed-average tag density
  // (~60%), but MeSH check-tags (Humans, Male, Female, Adult, ...) are
  // filtered upstream by ReciterDB and never enter this pipeline — see
  // #292. The 2,500 floor gives ~45% headroom on the current count and
  // catches any regression that drops the field on more than ~half the docs.
  const meshUiSmoke = await client.search({
    index,
    body: { query: { term: { meshDescriptorUi: "D001943" } } },
    size: 0,
  });
  if ((meshUiSmoke.body.hits.total as { value: number }).value < 2_500) {
    throw new Error(
      `[smoke] scholars-publications: term: meshDescriptorUi = "D001943" returned ` +
        `${(meshUiSmoke.body.hits.total as { value: number }).value} hits ` +
        `(expected > 2,500) — extractMeshDescriptorUis regression suspected (see SPEC §5.4.1)`,
    );
  }

  // reciterParentTopicId is the #259 §1.6 OR-of-evidence anchor field.
  // Omit-on-empty per `buildReciterParentTopicIdField`: docs with no
  // topic rows shouldn't carry the field. A healthy index has it on at
  // least one publication.
  const withTopicId = await client.count({
    index,
    body: { query: { exists: { field: "reciterParentTopicId" } } },
  });
  if (withTopicId.body.count === 0) {
    throw new Error(
      "[smoke] scholars-publications: no doc carries reciterParentTopicId — §1.6 OR-of-evidence path is dead",
    );
  }
}

async function assertFundingIndexHealth(
  client: ReturnType<typeof searchClient>,
  index: string,
): Promise<void> {
  const total = await client.count({ index });
  if (total.body.count === 0) {
    throw new Error("[smoke] scholars-funding index is empty after indexFunding()");
  }

  // Issue #291 — keyword-coverage check. A soft warning, not a throw:
  // `grant.keywords` is populated only after ReCiterDB's retrieveReporter.py
  // captures the term columns (cross-repo — issue #291 PR A) and the reporter
  // ETL re-runs against the refreshed reciterdb. Until that pipeline is live,
  // 0 docs carry keywords and that is expected — warn so the signal is visible
  // without bricking the index build. Promote to a throw once keyword data is
  // established (cf. the meshTerms hard assertion on the publications index).
  const withKeywords = await client.count({
    index,
    body: { query: { exists: { field: "keywords" } } },
  });
  if (withKeywords.body.count === 0) {
    console.warn(
      `[smoke] scholars-funding: 0/${total.body.count} docs carry keywords — ` +
        `expected until issue #291's RePORTER term pipeline is live`,
    );
  } else {
    console.log(
      `[smoke] scholars-funding: ${withKeywords.body.count}/${total.body.count} docs carry keywords`,
    );
  }

  // Issue #295 — meshDescriptorUi coverage. Soft warning, same rationale as
  // the keyword check above: the field populates only after the reporter
  // ETL's MeSH resolution pass (step 3) runs and the funding index is
  // rebuilt. Promote to a throw once a green resolver + reindex cycle is
  // established (cf. the meshTerms hard assertion on the publications index).
  const withMeshUi = await client.count({
    index,
    body: { query: { exists: { field: "meshDescriptorUi" } } },
  });
  if (withMeshUi.body.count === 0) {
    console.warn(
      `[smoke] scholars-funding: 0/${total.body.count} docs carry meshDescriptorUi — ` +
        `expected until issue #295's MeSH resolution pass has run + reindexed`,
    );
  } else {
    console.log(
      `[smoke] scholars-funding: ${withMeshUi.body.count}/${total.body.count} docs carry meshDescriptorUi`,
    );
  }
}

async function assertOpportunitiesIndexHealth(
  client: ReturnType<typeof searchClient>,
  index: string,
): Promise<void> {
  const total = await client.count({ index });
  if (total.body.count === 0) {
    throw new Error("[smoke] scholars-opportunities index is empty after indexOpportunities()");
  }

  // SPS-side MeSH flat-fill coverage — the direct guard against the 0/831
  // silent-rot one layer down (a vocab-load or resolver regression would zero
  // the field on every doc and re-deaden the axis). Soft-warn FIRST (per the
  // flat-fill spec §8): warn at 0 and below 50% so a regression is visible
  // without bricking the build; promote the 0-case to a throw once a green
  // flat-fill + reindex cycle is established. `exists` counts docs with ≥1 UI
  // (an empty array does not match), mirroring the funding-index smoke.
  const withMeshUi = await client.count({
    index,
    body: { query: { exists: { field: "meshDescriptorUi" } } },
  });
  const pct = Math.round((100 * withMeshUi.body.count) / total.body.count);
  if (withMeshUi.body.count === 0) {
    console.warn(
      `[smoke] scholars-opportunities: 0/${total.body.count} docs carry meshDescriptorUi — ` +
        `MeSH flat-fill produced nothing (vocab load or resolver regression?)`,
    );
  } else if (pct < 50) {
    console.warn(
      `[smoke] scholars-opportunities: only ${withMeshUi.body.count}/${total.body.count} ` +
        `(${pct}%) docs carry meshDescriptorUi (expected ≳70%)`,
    );
  } else {
    console.log(
      `[smoke] scholars-opportunities: ${withMeshUi.body.count}/${total.body.count} ` +
        `(${pct}%) docs carry meshDescriptorUi`,
    );
  }

  // Prestige-score coverage — the prestige axis (badge + "Prestige" sort) reads
  // prestige.score off `_source`. Unlike meshDescriptorUi this field is mapped
  // `enabled: false` (stored, not indexed), so it can't be `exists`-counted;
  // sample `_source.prestige` and count numeric scores instead. Soft-warn (no
  // throw), same rationale as the meshDescriptorUi check above: the prestige
  // producer (ReciterAI) populates the field out-of-band, so a low ratio is
  // expected until that lands + reindexes — warn so the gap stays visible.
  const prestigeSample = await client.search({
    index,
    body: {
      query: { match_all: {} },
      _source: ["prestige"],
      size: Math.min(total.body.count, 10_000),
    },
  });
  const prestigeHits = prestigeSample.body.hits.hits as Array<{
    _source?: { prestige?: { score?: unknown } };
  }>;
  const withPrestige = prestigeHits.filter(
    (h) => typeof h._source?.prestige?.score === "number",
  ).length;
  const prestigePct = prestigeHits.length
    ? Math.round((100 * withPrestige) / prestigeHits.length)
    : 0;
  if (prestigeHits.length === 0 || withPrestige / prestigeHits.length < 0.5) {
    console.warn(
      `[smoke] scholars-opportunities: only ${withPrestige}/${prestigeHits.length} ` +
        `(${prestigePct}%) docs carry a numeric prestige.score — ` +
        `expected until the ReciterAI prestige producer has run + reindexed`,
    );
  } else {
    console.log(
      `[smoke] scholars-opportunities: ${withPrestige}/${prestigeHits.length} ` +
        `(${prestigePct}%) docs carry a numeric prestige.score`,
    );
  }
}

async function indexOpportunities(concreteIndex: string) {
  const client = searchClient();
  // GrantRecs Phase 2 — project research opportunities into their index. One doc
  // per `opportunity` row; non-research rows are excluded at the source (the ETL
  // mapper already drops them, but the filter is cheap insurance), and
  // manually-suppressed rows drop out here on the nightly rebuild (matcha-admin
  // Phase 1b). The pure shaping (topic gate, _source payload) is buildOpportunityDoc.
  const rows = (await prisma.opportunity.findMany({
    where: OPPORTUNITY_INDEX_WHERE,
    select: {
      opportunityId: true,
      title: true,
      synopsis: true,
      sponsor: true,
      status: true,
      mechanism: true,
      eligibilityFlags: true,
      cfdaList: true,
      openDate: true,
      dueDate: true,
      primaryTopicId: true,
      topicVector: true,
      appealByStage: true,
      meshDescriptorUi: true,
      prestige: true,
      isHonorific: true,
      awardCeiling: true,
      numberOfAwards: true,
      wcmInternalDeadline: true,
    },
  })) as unknown as OpportunityIndexRow[];

  if (rows.length === 0) return 0;

  // SPS-side MeSH flat-fill: the opp side of meshOverlap is 0/831 because
  // ReciterAI emits no MeSH. Derive descriptor UIs from the opportunity's OWN
  // text (title + synopsis) via the entry-term lookup index, populating the
  // existing meshDescriptorUi field so the dead flat axis fires. Text-derived
  // (never from topic_vector — that would be circular with topicAffinity). Only
  // fills when empty, so a future upstream producer's value still wins. In-memory
  // after the first getMeshMap() load, so the per-row cost is a string scan.
  for (const r of rows) {
    const existing = Array.isArray(r.meshDescriptorUi) ? r.meshDescriptorUi : [];
    if (existing.length === 0) {
      r.meshDescriptorUi = await extractMeshUisFromText(`${r.title} ${r.synopsis ?? ""}`);
    }
  }

  await bulkIndexDocs(
    client,
    concreteIndex,
    rows.map((r) => buildOpportunityDoc(r)),
    "Opportunities",
  );
  console.log(`  ...indexed ${rows.length} opportunities`);
  await client.indices.refresh({ index: concreteIndex });
  return rows.length;
}

/**
 * Pre-swap validation gate (reliability-audit PR-2). Runs against the
 * fully-written NEW concrete index BEFORE the alias moves: (1) doc-count
 * shrink check vs whatever the live alias currently serves — the corpora only
 * grow in normal operation, so a >20% drop means a truncated corpus read or an
 * indexer bug; (2) the per-index smoke assertions, previously run after the
 * swap (too late — an empty or field-dropped index was already live). A throw
 * here makes rebuildAliasedIndex delete the new index and leave the previous
 * version serving, which is strictly better than swapping in a bad one.
 * Operator escape: ETL_GUARD_BYPASS="search-index:<alias>" (or "all").
 */
function preSwapGate(
  client: ReturnType<typeof searchClient>,
  alias: string,
  health: (client: ReturnType<typeof searchClient>, index: string) => Promise<void>,
) {
  return async (newIndex: string, docsIndexed: number): Promise<void> => {
    const live = await client.count({ index: alias }, { ignore: [404] });
    const liveCount =
      live.statusCode === 200 ? ((live.body as { count?: number }).count ?? 0) : 0;
    assertSourceVolume(`search-index:${alias}`, {
      incoming: docsIndexed,
      existing: liveCount,
      maxDropPct: 20,
    });
    // Dev-only escape hatch. The health asserts expect real-corpus
    // content (e.g. "Neoplasms" MeSH, a non-empty trials index) that the
    // synthetic `npm run seed` fixtures lack. Inert in the ETL image
    // (NODE_ENV=production), so prod swaps stay gated.
    if (process.env.SEARCH_INDEX_SKIP_HEALTH === "1" && process.env.NODE_ENV !== "production") {
      console.warn(`  ...SEARCH_INDEX_SKIP_HEALTH=1: skipping health asserts for ${newIndex}`);
    } else {
      await health(client, newIndex);
    }
    console.log(
      `  ...pre-swap gate passed for ${newIndex} (${docsIndexed} docs vs ${liveCount} live)`,
    );
  };
}

async function main() {
  const selected = parseSelected(process.argv.slice(2));
  const counts: Partial<Record<SourceType, number>> = {};

  const client = searchClient();

  if (selected.has("people")) {
    console.log(`Rebuilding ${PEOPLE_INDEX} via alias swap...`);
    const { docsIndexed, newIndex, deleted } = await rebuildAliasedIndex({
      client,
      alias: PEOPLE_INDEX,
      mapping: peopleIndexMapping,
      fillFn: indexPeople,
      preSwapCheck: preSwapGate(client, PEOPLE_INDEX, assertPeopleIndexHealth),
    });
    counts.people = docsIndexed;
    console.log(
      `  ...swapped ${PEOPLE_INDEX} -> ${newIndex}` +
        (deleted.length > 0 ? ` (pruned ${deleted.join(", ")})` : ""),
    );
  }

  if (selected.has("publications")) {
    console.log(`Rebuilding ${PUBLICATIONS_INDEX} via alias swap...`);
    const { docsIndexed, newIndex, deleted } = await rebuildAliasedIndex({
      client,
      alias: PUBLICATIONS_INDEX,
      mapping: publicationsIndexMapping,
      fillFn: indexPublications,
      preSwapCheck: preSwapGate(client, PUBLICATIONS_INDEX, assertPublicationsIndexHealth),
    });
    counts.publications = docsIndexed;
    console.log(
      `  ...swapped ${PUBLICATIONS_INDEX} -> ${newIndex}` +
        (deleted.length > 0 ? ` (pruned ${deleted.join(", ")})` : ""),
    );
  }

  if (selected.has("funding")) {
    console.log(`Rebuilding ${FUNDING_INDEX} via alias swap...`);
    const { docsIndexed, newIndex, deleted } = await rebuildAliasedIndex({
      client,
      alias: FUNDING_INDEX,
      mapping: fundingIndexMapping,
      fillFn: indexFunding,
      preSwapCheck: preSwapGate(client, FUNDING_INDEX, assertFundingIndexHealth),
    });
    counts.funding = docsIndexed;
    console.log(
      `  ...swapped ${FUNDING_INDEX} -> ${newIndex}` +
        (deleted.length > 0 ? ` (pruned ${deleted.join(", ")})` : ""),
    );
  }

  if (selected.has("opportunities")) {
    console.log(`Rebuilding ${OPPORTUNITIES_INDEX} via alias swap...`);
    const { docsIndexed, newIndex, deleted } = await rebuildAliasedIndex({
      client,
      alias: OPPORTUNITIES_INDEX,
      mapping: opportunitiesIndexMapping,
      fillFn: indexOpportunities,
      preSwapCheck: preSwapGate(client, OPPORTUNITIES_INDEX, assertOpportunitiesIndexHealth),
    });
    counts.opportunities = docsIndexed;
    console.log(
      `  ...swapped ${OPPORTUNITIES_INDEX} -> ${newIndex}` +
        (deleted.length > 0 ? ` (pruned ${deleted.join(", ")})` : ""),
    );
  }

  // The trials tab is new and flag-gated (SEARCH_TRIALS_TAB), and this step is
  // tier "abort" in the nightly: a trials failure must not halt the whole run.
  // A failed rebuild never moves the alias, so the previous index keeps serving.
  if (selected.has("trials")) {
    console.log(`Rebuilding ${TRIALS_INDEX} via alias swap...`);
    try {
      const { docsIndexed, newIndex, deleted } = await rebuildAliasedIndex({
        client,
        alias: TRIALS_INDEX,
        mapping: trialsIndexMapping,
        fillFn: indexTrials,
        preSwapCheck: preSwapGate(client, TRIALS_INDEX, assertTrialsIndexHealth),
      });
      counts.trials = docsIndexed;
      console.log(
        `  ...swapped ${TRIALS_INDEX} -> ${newIndex}` +
          (deleted.length > 0 ? ` (pruned ${deleted.join(", ")})` : ""),
      );
    } catch (err) {
      console.error(
        JSON.stringify({
          event: "search_index_trials_failed",
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  }

  // Smoke checks now run inside each preSwapGate against the NEW concrete
  // index before its alias moves — a failing rebuild leaves the previous
  // version serving instead of publishing an empty/broken index.

  const parts: string[] = [];
  if (counts.people !== undefined) parts.push(`${counts.people} scholars`);
  if (counts.publications !== undefined) parts.push(`${counts.publications} publications`);
  if (counts.funding !== undefined) parts.push(`${counts.funding} funding projects`);
  if (counts.opportunities !== undefined) parts.push(`${counts.opportunities} opportunities`);
  if (counts.trials !== undefined) parts.push(`${counts.trials} clinical trials`);
  console.log(`Indexed ${parts.join(", ")}.`);
}

// Run the indexer only when this file is executed as a script — never when
// it is imported. The pure helpers now live in `lib/search-index-docs.ts`
// (Phase 4b C2) — they were previously exported from this module solely
// for unit tests, which triggered `main()` inside the vitest worker if the
// guard wasn't in place. The guard stays because this file remains a script
// entry point (`npm run search:index` → `tsx etl/search-index/index.ts`).
if (!process.env.VITEST) {
  withEtlRun("SearchIndex", main)
    .catch((err) => {
      console.error(err);
      process.exit(1);
    })
    .finally(disconnect);
}
