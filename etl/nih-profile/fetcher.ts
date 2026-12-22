/**
 * Issue #90 — direct NIH RePORTER /projects/search client.
 *
 * Reads `principal_investigators[].profile_id` for every project where
 * `org_names` includes WCM. The PI profile_id is the stable NIH-side key
 * that drives the outbound "View NIH portfolio on RePORTER" link on the
 * scholar profile.
 *
 * Pagination strategy: NIH RePORTER caps offset at 9,999, and WCM has
 * ~15K total projects across all years. Partitioning by fiscal_year
 * keeps each call's result set well under the cap (~660/year currently).
 *
 * Rate limit: NIH publishes 1 req/sec. The fetcher sleeps between pages
 * regardless of upstream backoff signals — no need to be more aggressive.
 */

const NIH_API = "https://api.reporter.nih.gov/v2/projects/search";
const NIH_PUBLICATIONS_API = "https://api.reporter.nih.gov/v2/publications/search";
/** RePORTER rows per request; `searchProjectsByPiName` reads one page only. */
export const PAGE_LIMIT = 500;
/** core_project_nums per publications/search request. Keeps the criteria array
 *  bounded; a candidate's cores are unioned across batches by the caller. */
const CORE_NUMS_BATCH = 50;
const REQ_DELAY_MS = 1000;
const ORG_NAME = "WEILL MEDICAL COLL OF CORNELL UNIV";

/** Subset of fields we actually consume — RePORTER returns much more. */
export type ReporterPI = {
  profile_id: number;
  first_name: string | null;
  middle_name: string | null;
  last_name: string | null;
  full_name: string | null;
  is_contact_pi: boolean;
  title: string | null;
};

export type ReporterProject = {
  appl_id: number;
  core_project_num: string | null;
  project_end_date: string | null;
  principal_investigators: ReporterPI[];
};

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

// #1514 — RePORTER intermittently returns a transient 429/5xx or drops the
// connection; without a retry a single blip aborted the entire NihProfile run
// mid-backfill. Retry those (and network throws) with exponential backoff off
// the 1 req/s base. Non-retryable statuses (4xx other than 408/429) return
// immediately so the caller still throws its own contextual `HTTP <status>`
// error. Retry-After isn't parsed — exponential backoff is enough for a nightly
// job already throttled to 1 req/s.
const MAX_FETCH_RETRIES = 4;
const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504]);

async function fetchReporterWithRetry(
  url: string,
  init: RequestInit,
): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= MAX_FETCH_RETRIES; attempt++) {
    if (attempt > 0) {
      // 1s, 2s, 4s, 8s (capped at 15s) — off the same 1 req/s base delay.
      await sleep(Math.min(REQ_DELAY_MS * 2 ** (attempt - 1), 15_000));
    }
    let resp: Response;
    try {
      resp = await fetch(url, init);
    } catch (err) {
      lastErr = err; // network/DNS/timeout — transient, retry
      continue;
    }
    if (resp.ok || !RETRYABLE_STATUS.has(resp.status)) return resp;
    // Retryable status: on the final attempt hand the response back so the
    // caller throws its contextual error; otherwise loop and back off.
    if (attempt === MAX_FETCH_RETRIES) return resp;
  }
  // Only reached when every attempt threw (network errors, never an HTTP resp).
  throw new Error(
    `NIH RePORTER request to ${url} failed after ${MAX_FETCH_RETRIES + 1} attempts: ` +
      (lastErr instanceof Error ? lastErr.message : String(lastErr)),
  );
}

async function fetchOnePage(
  fiscalYear: number,
  offset: number,
): Promise<{ results: ReporterProject[]; total: number }> {
  const resp = await fetchReporterWithRetry(NIH_API, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      criteria: {
        org_names: [ORG_NAME],
        fiscal_years: [fiscalYear],
      },
      include_fields: [
        "ApplId",
        "CoreProjectNum",
        "ProjectEndDate",
        "PrincipalInvestigators",
      ],
      limit: PAGE_LIMIT,
      offset,
    }),
    cache: "no-store",
  });
  if (!resp.ok) {
    throw new Error(
      `NIH RePORTER /projects/search failed: HTTP ${resp.status} (FY ${fiscalYear}, offset ${offset})`,
    );
  }
  const data = (await resp.json()) as {
    meta?: { total?: number };
    results?: Array<{
      appl_id: number;
      core_project_num: string | null;
      project_end_date: string | null;
      principal_investigators?: ReporterPI[];
    }>;
  };
  const results: ReporterProject[] = (data.results ?? []).map((r) => ({
    appl_id: r.appl_id,
    core_project_num: r.core_project_num,
    project_end_date: r.project_end_date,
    // RePORTER occasionally returns PIs without a profile_id (legacy
    // entries, placeholder rows). Drop them at the boundary so the
    // resolver never has to think about null IDs.
    principal_investigators: (r.principal_investigators ?? []).filter(
      (pi) => typeof pi.profile_id === "number" && pi.profile_id > 0,
    ),
  }));
  return { results, total: data.meta?.total ?? 0 };
}

/**
 * Fetch every WCM-attributed project across the requested fiscal-year
 * range, oldest year last. Yields one project at a time so the caller can
 * stream into the resolver without buffering the full dataset in memory.
 */
export async function* iterateWcmProjects(opts: {
  fromFiscalYear: number;
  toFiscalYear: number;
}): AsyncGenerator<ReporterProject, void, undefined> {
  const { fromFiscalYear, toFiscalYear } = opts;
  for (let fy = toFiscalYear; fy >= fromFiscalYear; fy--) {
    let offset = 0;
    let pageNum = 0;
    let total: number | null = null;
    while (true) {
      const { results, total: t } = await fetchOnePage(fy, offset);
      if (total === null) {
        total = t;
        if (total === 0) break; // year has no WCM projects
      }
      for (const proj of results) yield proj;
      pageNum++;
      offset += results.length;
      if (results.length < PAGE_LIMIT || offset >= total) break;
      // Defensive: NIH caps offset at 9,999. If a single FY ever exceeds
      // that, we'd silently drop the tail. Loud-fail instead.
      if (offset >= 9999) {
        throw new Error(
          `FY ${fy} exceeds NIH RePORTER's 9,999-offset cap (total ${total}). ` +
            `Sub-partition (e.g. by activity_code) before backfilling further.`,
        );
      }
      await sleep(REQ_DELAY_MS);
    }
    if (total !== null && total > 0) {
      console.log(`  FY ${fy}: ${total} projects (${pageNum} page${pageNum === 1 ? "" : "s"})`);
    }
    await sleep(REQ_DELAY_MS);
  }
}

/**
 * Issue #90 (subaward path) — search RePORTER by PI name. Recovers
 * scholars who hold WCM subawards on someone else's prime grant: the
 * sub-PI doesn't appear in the prime project's `principal_investigators[]`,
 * but RePORTER's `pi_names` filter indexes them. The matched results
 * carry `principal_investigators[]` from projects where the scholar was
 * the contact PI elsewhere (previous institution, prior R01, etc.) — and
 * those entries carry the same profile_id we need.
 *
 * Caller passes one (firstName, lastName) per call. Single-page only —
 * if a scholar has more than 500 NIH projects we'd hit edge cases worth
 * investigating manually anyway.
 */
export async function searchProjectsByPiName(opts: {
  firstName: string;
  lastName: string;
}): Promise<ReporterProject[]> {
  const resp = await fetchReporterWithRetry(NIH_API, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      criteria: {
        pi_names: [{ first_name: opts.firstName, last_name: opts.lastName }],
      },
      include_fields: [
        "ApplId",
        "CoreProjectNum",
        "ProjectEndDate",
        "PrincipalInvestigators",
      ],
      limit: PAGE_LIMIT,
      offset: 0,
    }),
    cache: "no-store",
  });
  if (!resp.ok) {
    throw new Error(
      `NIH RePORTER pi_names search failed: HTTP ${resp.status} (${opts.firstName} ${opts.lastName})`,
    );
  }
  const data = (await resp.json()) as {
    results?: Array<{
      appl_id: number;
      core_project_num: string | null;
      project_end_date: string | null;
      principal_investigators?: ReporterPI[];
    }>;
  };
  return (data.results ?? []).map((r) => ({
    appl_id: r.appl_id,
    core_project_num: r.core_project_num,
    project_end_date: r.project_end_date,
    principal_investigators: (r.principal_investigators ?? []).filter(
      (pi) => typeof pi.profile_id === "number" && pi.profile_id > 0,
    ),
  }));
}

/**
 * Look up the projects (and thus the PI names) for a set of NIH eRA Commons
 * `profile_id`s. Used by the one-off `cleanup-misattributed` script (#766) to
 * recover the real name behind a `nih_profile_id` so a wrong-person row can be
 * told from a legitimate one — `person_nih_profile` stores only the id.
 *
 * `criteria.pi_profile_ids` matches any project where one of the listed
 * profile_ids is a PI; the returned `principal_investigators[]` carry the
 * canonical full_name for that id. Pass a bounded batch (≤ ~50) per call.
 */
export async function searchProjectsByProfileIds(
  profileIds: number[],
): Promise<ReporterProject[]> {
  if (profileIds.length === 0) return [];
  const resp = await fetchReporterWithRetry(NIH_API, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      criteria: { pi_profile_ids: profileIds },
      include_fields: [
        "ApplId",
        "CoreProjectNum",
        "ProjectEndDate",
        "PrincipalInvestigators",
      ],
      limit: PAGE_LIMIT,
      offset: 0,
    }),
    cache: "no-store",
  });
  if (!resp.ok) {
    throw new Error(
      `NIH RePORTER pi_profile_ids search failed: HTTP ${resp.status} (${profileIds.length} ids)`,
    );
  }
  const data = (await resp.json()) as {
    results?: Array<{
      appl_id: number;
      core_project_num: string | null;
      project_end_date: string | null;
      principal_investigators?: ReporterPI[];
    }>;
  };
  return (data.results ?? []).map((r) => ({
    appl_id: r.appl_id,
    core_project_num: r.core_project_num,
    project_end_date: r.project_end_date,
    principal_investigators: (r.principal_investigators ?? []).filter(
      (pi) => typeof pi.profile_id === "number" && pi.profile_id > 0,
    ),
  }));
}

/** Sleep helper — exposed so the orchestrator can throttle batch loops
 *  without re-importing setTimeout. */
export function sleepBetweenRequests(): Promise<void> {
  return sleep(REQ_DELAY_MS);
}

/** One RePORTER publication linkage row — a grant's `core_project_num` paired
 *  with a PubMed id (and the linking application id). The PMID is what the v2
 *  matcher intersects with a scholar's trusted PubMed set. */
export type ReporterPublication = {
  coreProjectNum: string | null;
  pmid: number;
  applId: number | null;
};

/**
 * v2 PMID-overlap matcher (spec §4.3) — fetch the publications linked to a set of
 * grant `core_project_num`s via RePORTER `POST /v2/publications/search`. Same
 * public API + 1 req/s throttle as the project fetchers above. The core-num set
 * is chunked (the criteria array is bounded) and each chunk is offset-paginated;
 * the caller unions the returned PMIDs into a candidate's `grantPmids` Set, so
 * cross-chunk duplicates are harmless. Returns one row per (core, pmid) linkage.
 * A chunk over RePORTER's 9,999-offset cap falls back to per-core fetches (#2592).
 * A core that alone exceeds the cap (e.g. a ~33k-publication cancer-center P30)
 * is re-fetched restricted to `restrictToPmids` — RePORTER ANDs `pmids` with
 * `core_project_nums`, and it offers no date/year criterion to window on — so the
 * rows returned for that core are exactly its linkages to those PMIDs, which is
 * all the PMID-overlap count needs. Without `restrictToPmids` such a core is
 * skipped with a warning.
 */
export async function fetchPublicationsByCoreProjectNums(
  coreNums: string[],
  restrictToPmids?: Iterable<number>,
  /** #3071 — filled with each core (upper-cased) whose rows came back
   *  restricted to `restrictToPmids` or not at all, i.e. whose returned link
   *  set is NOT the core's full one. */
  restrictedOut?: Set<string>,
): Promise<ReporterPublication[]> {
  const cores = coreNums.filter((c) => !!c && c.trim().length > 0);
  if (cores.length === 0) return [];
  const pmids = [...new Set(restrictToPmids ?? [])].filter((p) => p > 0);
  const out: ReporterPublication[] = [];

  for (let i = 0; i < cores.length; i += CORE_NUMS_BATCH) {
    const batch = cores.slice(i, i + CORE_NUMS_BATCH);
    const rows = await fetchPublicationPages(batch);
    if (rows) {
      out.push(...rows);
      continue;
    }
    // #2592 — the batch overflows the offset cap: re-fetch core by core; a core
    // that overflows on its own is re-fetched restricted to `pmids`, and skipped
    // only if that is impossible, so the candidate is still evaluated.
    for (const core of batch) {
      let coreRows = batch.length > 1 ? await fetchPublicationPages([core]) : null;
      if (!coreRows) {
        restrictedOut?.add(core.toUpperCase());
        coreRows = await fetchCorePublicationsForPmids(core, pmids);
      }
      if (coreRows) {
        out.push(...coreRows);
      } else {
        console.warn(
          `  publications for core ${core} exceed RePORTER's 9,999-offset cap; ` +
            `skipping that core (remaining cores still evaluated).`,
        );
      }
    }
  }
  return out;
}

/** PMIDs per `pmids`-restricted request for an over-cap core. Each slice
 *  returns at most one row per (pmid, linking appl_id), far under the cap. */
const PMIDS_BATCH = 500;

/** #2592 — an over-cap core's linkages to `pmids` only, sliced so each request
 *  stays under the offset cap; null when there are no PMIDs to restrict to or a
 *  slice still overflows (the caller then skips the core). */
async function fetchCorePublicationsForPmids(
  core: string,
  pmids: number[],
): Promise<ReporterPublication[] | null> {
  if (pmids.length === 0) return null;
  const out: ReporterPublication[] = [];
  for (let i = 0; i < pmids.length; i += PMIDS_BATCH) {
    const rows = await fetchPublicationPages([core], pmids.slice(i, i + PMIDS_BATCH));
    if (!rows) return null;
    out.push(...rows);
  }
  return out;
}

/** RePORTER rejects offsets past this, so a larger result set can't be paged. */
const REPORTER_OFFSET_CAP = 9999;

/** Every publication row linked to `cores` (and, when given, to one of `pmids`),
 *  or null when the result set exceeds the 9,999-offset cap (detected from the
 *  first page's total, before paging). */
async function fetchPublicationPages(
  cores: string[],
  pmids?: number[],
): Promise<ReporterPublication[] | null> {
  const out: ReporterPublication[] = [];
  let offset = 0;
  let total: number | null = null;
  while (true) {
    const resp = await fetchReporterWithRetry(NIH_PUBLICATIONS_API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        criteria: pmids ? { core_project_nums: cores, pmids } : { core_project_nums: cores },
        limit: PAGE_LIMIT,
        offset,
        // Unsorted, RePORTER reorders rows between pages: some repeat and others
        // are lost, a different set each run. Sorted by PMID it returns them all.
        sort_field: "pmid",
        sort_order: "asc",
      }),
      cache: "no-store",
    });
    if (!resp.ok) {
      throw new Error(
        `NIH RePORTER /publications/search failed: HTTP ${resp.status} ` +
          `(${cores.length} cores, offset ${offset})`,
      );
    }
    const data = (await resp.json()) as {
      meta?: { total?: number };
      results?: Array<{
        coreproject?: string | null;
        pmid?: number | null;
        applid?: number | null;
      }>;
    };
    await sleep(REQ_DELAY_MS);
    if (total === null) {
      total = data.meta?.total ?? 0;
      if (total > REPORTER_OFFSET_CAP) return null;
    }
    const results = data.results ?? [];
    for (const r of results) {
      // Drop rows without a usable PMID — they can't discriminate a candidate.
      if (typeof r.pmid !== "number" || r.pmid <= 0) continue;
      out.push({
        coreProjectNum: r.coreproject ?? null,
        pmid: r.pmid,
        applId: typeof r.applid === "number" ? r.applid : null,
      });
    }
    offset += results.length;
    if (results.length < PAGE_LIMIT || offset >= total) break;
  }
  return out;
}

/**
 * #2020 follow-up — project periods for a set of core project numbers,
 * straight from NIH RePORTER's public API. Used by etl/infoed's undated-award
 * backfill in place of the `reciterdb.grant_reporter_project` mirror (a WCM-
 * side sync job we don't control): a live check against 73 still-open gaps
 * (2026-07-31) found 30 with a valid RePORTER period the mirror didn't have —
 * `project_nums` matches every fiscal-year/support-type row sharing a core
 * (confirmed against 5U2GGH000545-05: 11 rows, one core), so the union of
 * their start/end dates is the award's full span. No auth, no VPC.
 */
export async function fetchProjectPeriodsByCoreProjectNums(
  coreNums: string[],
): Promise<Map<string, { start: Date; end: Date }>> {
  const out = new Map<string, { start: Date; end: Date }>();
  const cores = [...new Set(coreNums.filter((c) => !!c && c.trim().length > 0))];
  if (cores.length === 0) return out;

  for (let i = 0; i < cores.length; i += CORE_NUMS_BATCH) {
    const batch = cores.slice(i, i + CORE_NUMS_BATCH);
    let offset = 0;
    let total: number | null = null;
    while (true) {
      const resp = await fetchReporterWithRetry(NIH_API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          criteria: { project_nums: batch },
          include_fields: ["CoreProjectNum", "ProjectStartDate", "ProjectEndDate"],
          limit: PAGE_LIMIT,
          offset,
        }),
        cache: "no-store",
      });
      if (!resp.ok) {
        throw new Error(
          `NIH RePORTER project_nums period search failed: HTTP ${resp.status} ` +
            `(${batch.length} cores, offset ${offset})`,
        );
      }
      const data = (await resp.json()) as {
        meta?: { total?: number };
        results?: Array<{
          core_project_num?: string | null;
          project_start_date?: string | null;
          project_end_date?: string | null;
        }>;
      };
      const results = data.results ?? [];
      for (const r of results) {
        if (!r.core_project_num || !r.project_start_date || !r.project_end_date) continue;
        const cpn = r.core_project_num.toUpperCase();
        const start = new Date(r.project_start_date);
        const end = new Date(r.project_end_date);
        const prev = out.get(cpn);
        out.set(cpn, {
          start: prev && prev.start < start ? prev.start : start,
          end: prev && prev.end > end ? prev.end : end,
        });
      }
      if (total === null) total = data.meta?.total ?? 0;
      offset += results.length;
      if (results.length < PAGE_LIMIT || offset >= total) break;
      if (offset >= 9999) {
        throw new Error(
          `project_nums batch [${batch.join(",")}] exceeds the 9,999-offset ` +
            `cap (total ${total}). Sub-batch before fetching further.`,
        );
      }
      await sleep(REQ_DELAY_MS);
    }
    await sleep(REQ_DELAY_MS);
  }
  return out;
}

/** Enrichment fields for one core project number, taken from its latest
 *  `appl_id`. `projectTerms` is RePORTER's `terms` (angle-bracket delimited);
 *  `prefTerms` is `pref_terms` (semicolon delimited). Both are passed to
 *  `parseReporterTerms` unchanged. */
export type ReporterEnrichment = {
  applId: number;
  abstractText: string | null;
  /** RePORTER `phr_text`, the Public Health Relevance statement. */
  phrText: string | null;
  projectTerms: string | null;
  prefTerms: string | null;
};

/**
 * #2182 — abstract / terms / applId straight from RePORTER, keyed by core
 * project number.
 *
 * Replaces a read of `reciterdb.grant_reporter_project`, a mirror synced by a
 * script in another repository. That mirror is scoped to WCM-as-prime-org (a
 * single distinct `org_name`), and an incoming subaward's core project number
 * belongs to the PRIME institution — so no subaward could ever match it, and
 * enrichment on subaward grants was 0 of 19 when measured. `/projects/search`
 * filtered by `project_nums` applies no org filter, so the same lookup that
 * failed against the mirror succeeds here.
 *
 * Semantics match the query this replaces: one row per core, taken from
 * MAX(appl_id) — the most recent fiscal year's award. Abstracts vary slightly
 * across renewal years and the latest is the one the Funding UI wants.
 */
export async function fetchProjectEnrichmentByCoreProjectNums(
  coreNums: string[],
): Promise<Map<string, ReporterEnrichment>> {
  const out = new Map<string, ReporterEnrichment>();
  const cores = [...new Set(coreNums.filter((c) => !!c && c.trim().length > 0))];
  if (cores.length === 0) return out;

  for (let i = 0; i < cores.length; i += CORE_NUMS_BATCH) {
    const batch = cores.slice(i, i + CORE_NUMS_BATCH);
    let offset = 0;
    let total: number | null = null;
    while (true) {
      const resp = await fetchReporterWithRetry(NIH_API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          criteria: { project_nums: batch },
          include_fields: [
            "ApplId",
            "CoreProjectNum",
            "AbstractText",
            "PhrText",
            "Terms",
            "PrefTerms",
          ],
          limit: PAGE_LIMIT,
          offset,
        }),
        cache: "no-store",
      });
      if (!resp.ok) {
        throw new Error(
          `NIH RePORTER project_nums enrichment search failed: HTTP ${resp.status} ` +
            `(${batch.length} cores, offset ${offset})`,
        );
      }
      const data = (await resp.json()) as {
        meta?: { total?: number };
        results?: Array<{
          appl_id?: number | null;
          core_project_num?: string | null;
          abstract_text?: string | null;
          phr_text?: string | null;
          terms?: string | null;
          pref_terms?: string | null;
        }>;
      };
      const results = data.results ?? [];
      for (const r of results) {
        if (!r.core_project_num || typeof r.appl_id !== "number") continue;
        const cpn = r.core_project_num.toUpperCase();
        const prev = out.get(cpn);
        // Keep the highest appl_id per core, mirroring the MAX(appl_id) the
        // replaced SQL picked. RePORTER returns one row per fiscal year, so
        // without this a later page could overwrite a newer award.
        if (prev && prev.applId >= r.appl_id) continue;
        out.set(cpn, {
          applId: r.appl_id,
          abstractText: r.abstract_text ?? null,
          phrText: r.phr_text ?? null,
          projectTerms: r.terms ?? null,
          prefTerms: r.pref_terms ?? null,
        });
      }
      if (total === null) total = data.meta?.total ?? 0;
      offset += results.length;
      if (results.length < PAGE_LIMIT || offset >= total) break;
      if (offset >= 9999) {
        throw new Error(
          `project_nums batch [${batch.join(",")}] exceeds the 9,999-offset ` +
            `cap (total ${total}). Sub-batch before fetching further.`,
        );
      }
      await sleep(REQ_DELAY_MS);
    }
    await sleep(REQ_DELAY_MS);
  }
  return out;
}

/** A RePORTER project row with the fiscal/financial fields the grant
 *  materialization (`etl/reporter-grants`) needs to build a `Grant` row —
 *  richer than {@link ReporterProject}, which only carries what the
 *  profile-id resolver consumes. One row = one fiscal year of one award. */
export type ReporterGrantProject = {
  appl_id: number;
  core_project_num: string | null;
  project_num: string | null;
  fiscal_year: number | null;
  project_start_date: string | null;
  project_end_date: string | null;
  award_amount: number | null;
  /** NIH award type ("1" new, "2" competing renewal, "5" non-competing, …)
   *  and notice date — report 29 counts a fiscal year's new awards by these,
   *  since a renewal keeps its original project start date. */
  award_type?: string | null;
  award_notice_date?: string | null;
  activity_code?: string | null;
  org_name: string | null;
  project_title: string | null;
  /** Every PI on this fiscal year's award, contact and multi-PI alike. Feeds
   *  the #3071 attribution cues (middle initial, co-PI co-authorship). */
  principal_investigators?: ReporterPI[];
};

/**
 * Fetch the full project history (every fiscal year of every award) for a set
 * of eRA Commons `profile_id`s, with the fiscal/financial fields the grant
 * materializer needs. Reuses the same `/projects/search` client + 1 req/s rate
 * limit as the resolver; pass one scholar's confirmed profile_id(s) per call so
 * the result is that person's union across institutions. Offset-paginated —
 * a single person's set is tiny, well under the 9,999 cap (loud-fails if not).
 */
export async function fetchGrantProjectsByProfileIds(
  profileIds: number[],
): Promise<ReporterGrantProject[]> {
  if (profileIds.length === 0) return [];
  return fetchGrantProjects({ pi_profile_ids: profileIds });
}

/** The same rows, for awards: every fiscal year of each core project number,
 *  subprojects included. */
export async function fetchGrantProjectsByCoreProjectNums(
  coreNums: readonly string[],
): Promise<ReporterGrantProject[]> {
  const cores = [...new Set(coreNums)];
  const out: ReporterGrantProject[] = [];
  for (let i = 0; i < cores.length; i += CORE_NUMS_BATCH) {
    if (i > 0) await sleep(REQ_DELAY_MS);
    out.push(...(await fetchGrantProjects({ project_nums: cores.slice(i, i + CORE_NUMS_BATCH) })));
  }
  return out;
}

async function fetchGrantProjects(
  criteria: { pi_profile_ids: number[] } | { project_nums: string[] },
): Promise<ReporterGrantProject[]> {
  const out: ReporterGrantProject[] = [];
  let offset = 0;
  let total: number | null = null;
  while (true) {
    const resp = await fetchReporterWithRetry(NIH_API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        criteria,
        include_fields: [
          "ApplId",
          "CoreProjectNum",
          "ProjectNum",
          "FiscalYear",
          "ProjectStartDate",
          "ProjectEndDate",
          "AwardAmount",
          "AwardType",
          "AwardNoticeDate",
          "ActivityCode",
          "Organization",
          "ProjectTitle",
          "PrincipalInvestigators",
        ],
        limit: PAGE_LIMIT,
        offset,
      }),
      cache: "no-store",
    });
    if (!resp.ok) {
      throw new Error(
        `NIH RePORTER grant search failed: HTTP ${resp.status} ` +
          `(${JSON.stringify(criteria).slice(0, 200)}, offset ${offset})`,
      );
    }
    const data = (await resp.json()) as {
      meta?: { total?: number };
      results?: Array<{
        appl_id: number;
        core_project_num: string | null;
        project_num: string | null;
        fiscal_year: number | null;
        project_start_date: string | null;
        project_end_date: string | null;
        award_amount: number | null;
        award_type?: string | null;
        award_notice_date?: string | null;
        activity_code?: string | null;
        organization?: { org_name?: string | null } | null;
        project_title: string | null;
        principal_investigators?: ReporterPI[] | null;
      }>;
    };
    const results = data.results ?? [];
    for (const r of results) {
      out.push({
        appl_id: r.appl_id,
        core_project_num: r.core_project_num,
        project_num: r.project_num,
        fiscal_year: r.fiscal_year,
        project_start_date: r.project_start_date,
        project_end_date: r.project_end_date,
        award_amount: r.award_amount,
        award_type: r.award_type ?? null,
        award_notice_date: r.award_notice_date ?? null,
        activity_code: r.activity_code ?? null,
        org_name: r.organization?.org_name ?? null,
        project_title: r.project_title,
        principal_investigators: r.principal_investigators ?? [],
      });
    }
    if (total === null) total = data.meta?.total ?? 0;
    offset += results.length;
    if (results.length < PAGE_LIMIT || offset >= total) break;
    if (offset >= 9999) {
      throw new Error(
        `${JSON.stringify(criteria).slice(0, 200)} exceeds the 9,999-offset cap ` +
          `(total ${total}). Sub-partition before fetching further.`,
      );
    }
    await sleep(REQ_DELAY_MS);
  }
  return out;
}
