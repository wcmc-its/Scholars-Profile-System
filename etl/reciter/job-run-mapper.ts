/**
 * Pure mapper: reciterdb's `job_run` ledger -> `etl_run` rows.
 *
 * The `ReCiter` row on /edit/etl-status only says our own copy from reciterdb
 * ran. If the cluster job that fills reciterdb fails, we reload yesterday's
 * data and that row stays green. The jobs now write one row per run into
 * `reciterdb.job_run`; mirroring the finished ones into `etl_run` puts them on
 * the same board, SLA grading and heartbeat alarm as everything else. Same idea
 * as etl/dynamodb/producer-run-mapper.ts, for the ReCiter side.
 *
 * Three rules, each one a way this would otherwise lie:
 *
 *  1. FINISHED ROWS ONLY. A healthy inst-client run is ~8 hours in when our
 *     nightly reads, and the board calls any attempt `running` for more than
 *     RUNNING_TIMEOUT_HOURS "stopped". A hung job is caught on the producer
 *     side instead (its next start closes the stale row as `failed`), and by
 *     freshness as the backstop.
 *  2. DETERMINISTIC ID, no watermark. A finished row never changes, so
 *     `reciterdb-job-run:<id>` plus `skipDuplicates` is idempotent. A `since`
 *     watermark on startedAt would drop a long run that finishes after a
 *     later-started manual rerun was already copied.
 *  3. TIMESTAMPS ARRIVE AS EPOCH MILLISECONDS. `job_run` stores UTC DATETIMEs;
 *     reading them as dates would apply the driver's time zone. JOB_RUN_SQL
 *     does the arithmetic in SQL, so no zone setting can shift an age.
 *
 * Status rides through verbatim (`success | failed | partial | skipped`), as in
 * the ReciterAI mapper: TRACKED decides which of them count as alive.
 *
 * ponytail: whole-run rows only. The per-step rows stay in reciterdb; a failed
 * or partial run already names its failed steps in `detail`. Copy step rows
 * only if per-step trends are wanted on the page.
 */

/** `job_run.job` -> `etl_run.source`. A job not listed here is dropped and logged. */
export const JOB_SOURCES: Readonly<Record<string, string>> = {
  // 22:30 UTC daily, the Java institutional client. FORWARD-DECLARED: it gains
  // its row later than the Python jobs, so it is not in TRACKED until its first
  // row is mirrored.
  "reciter-inst-client": "ReCiter-batch",
  // 14:30 UTC daily, update/run_all.py
  reciterdb: "ReCiterDB-nightly",
  // 12:00 UTC daily, buildIdentity.py
  "reciterdb-identity": "ReCiterDB-identity",
  // 03:00 UTC Sundays, webPageSeeds.py
  "reciterdb-web-seeds": "ReCiterDB-web-seeds",
  // 13:00 UTC on the 8th, syncCornellIdentities.py --apply
  "reciterdb-cornell-sync": "ReCiterDB-cornell-sync",
};

/** Finished whole-run rows from the last 14 days, timestamps as UTC epoch ms (rule 3). */
export const JOB_RUN_SQL = `
  SELECT id, job, status, rows_processed, detail,
         TIMESTAMPDIFF(MICROSECOND, '1970-01-01', started_at) DIV 1000 AS started_ms,
         TIMESTAMPDIFF(MICROSECOND, '1970-01-01', completed_at) DIV 1000 AS completed_ms
  FROM job_run
  WHERE step IS NULL
    AND completed_at IS NOT NULL
    AND started_at > UTC_TIMESTAMP() - INTERVAL 14 DAY
  ORDER BY id`;

export type JobRunRow = {
  id: number;
  job: string;
  status: string | null;
  rows_processed: number | null;
  detail: string | null;
  started_ms: number | null;
  completed_ms: number | null;
};

/** One `etl_run` row, ready for `createMany({ skipDuplicates: true })`. */
export type JobRunWrite = {
  id: string;
  source: string;
  status: string;
  startedAt: Date;
  completedAt: Date;
  rowsProcessed: number;
  errorMessage: string | null;
};

/** `etl_run.status` is VarChar(16). */
const STATUS_MAX = 16;

export function buildJobRunWrites(rows: readonly JobRunRow[]): {
  writes: JobRunWrite[];
  unknownJobs: string[];
} {
  const writes: JobRunWrite[] = [];
  const unknown = new Set<string>();

  for (const row of rows) {
    const status = (row.status ?? "").trim().toLowerCase();
    // Rule 1. The SQL already filters these; a row that slips through with no
    // end time or still `running` must not reach the board either.
    if (status === "" || status === "running") continue;
    const started = Number(row.started_ms);
    const completed = Number(row.completed_ms);
    if (row.started_ms === null || row.completed_ms === null) continue;
    if (!Number.isFinite(started) || !Number.isFinite(completed)) continue;

    const source = JOB_SOURCES[row.job];
    if (source === undefined) {
      unknown.add(row.job);
      continue;
    }

    const n = Number(row.rows_processed);
    const detail = typeof row.detail === "string" ? row.detail.trim() : "";
    writes.push({
      id: `reciterdb-job-run:${row.id}`,
      source,
      status: status.slice(0, STATUS_MAX),
      startedAt: new Date(started),
      completedAt: new Date(Math.max(started, completed)),
      rowsProcessed: Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0,
      errorMessage: detail === "" ? null : detail,
    });
  }

  return { writes, unknownJobs: [...unknown].sort() };
}
