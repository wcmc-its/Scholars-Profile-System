/**
 * The ReCiter cluster jobs that are running RIGHT NOW, for `/edit/etl-status`.
 *
 * The board itself only knows finished runs: etl/reciter mirrors them from
 * reciterdb's `job_run` ledger once a night, and deliberately skips rows still
 * `running` (see job-run-mapper.ts). So a 15-hour job in flight is invisible
 * there. This reads the ledger directly at page load instead: which whole-run
 * rows are open, which step each is on, and how long that job has usually
 * taken, which is all an "expected to finish around" needs.
 *
 * BEST-EFFORT, like the ledger itself: reciterdb unreachable, the table
 * missing, anything at all -> an empty list and one log line. The page must
 * render the same without this as it did before this existed.
 */
import { JOB_SOURCES } from "@/etl/reciter/job-run-mapper";
import { type EtlStatusClient, RUNNING_TIMEOUT_HOURS } from "@/lib/api/etl-status";
import { withReciterConnection } from "@/lib/sources/reciterdb";

export type RunningJob = {
  /** `etl_run.source` key, e.g. `ReCiter-batch`. */
  source: string;
  startedAt: Date;
  /** The step in flight, for jobs that record steps (the ReCiterDB nightly). */
  step: string | null;
  /** Median length of this job's recent good runs; null with no history yet. */
  typicalMs: number | null;
  /** How many runs that median is drawn from. */
  basedOn: number;
};

/**
 * Past every job's Kubernetes deadline (the longest is 23 h): an open row older
 * than this is an orphan the next start will close, not a run in progress.
 */
const ORPHAN_HOURS = 30;
const HISTORY_DAYS = 60;

/** Epoch ms computed in SQL, never a DATETIME through the driver: same rule as the mapper. */
const EPOCH_MS = "TIMESTAMPDIFF(MICROSECOND, '1970-01-01', started_at) DIV 1000";

const RUNNING_SQL = `SELECT job, step, ${EPOCH_MS} AS started_ms FROM job_run
  WHERE status = 'running' AND started_at > UTC_TIMESTAMP() - INTERVAL ${ORPHAN_HOURS} HOUR
  ORDER BY id`;

const HISTORY_SQL = `SELECT job, TIMESTAMPDIFF(SECOND, started_at, completed_at) AS seconds FROM job_run
  WHERE step IS NULL AND status IN ('success', 'partial') AND completed_at IS NOT NULL
    AND started_at > UTC_TIMESTAMP() - INTERVAL ${HISTORY_DAYS} DAY`;

export type RunningRow = { job: string; step: string | null; started_ms: number };
export type HistoryRow = { job: string; seconds: number };

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Pure: ledger rows -> one entry per job in flight. Rows arrive in id order. */
export function buildRunningJobs(running: RunningRow[], history: HistoryRow[]): RunningJob[] {
  const jobs = new Map<string, RunningJob>();
  for (const row of running) {
    const source = JOB_SOURCES[row.job];
    if (source === undefined) continue; // a job the board does not know: not guessed at
    if (row.step === null) {
      // Later id wins: a restart in the same night supersedes the earlier attempt.
      const past = history.filter((h) => h.job === row.job && h.seconds > 0).map((h) => h.seconds);
      jobs.set(row.job, {
        source,
        startedAt: new Date(Number(row.started_ms)),
        step: null,
        typicalMs: past.length === 0 ? null : median(past) * 1000,
        basedOn: past.length,
      });
    } else {
      const job = jobs.get(row.job);
      // Only a step that belongs to the open whole-run row, not a stray from an older one.
      if (job !== undefined && Number(row.started_ms) >= job.startedAt.getTime())
        job.step = row.step;
    }
  }
  return [...jobs.values()];
}

export async function loadRunningJobs(): Promise<RunningJob[]> {
  try {
    return await withReciterConnection(async (conn) => {
      const running = (await conn.query(RUNNING_SQL)) as RunningRow[];
      if (running.length === 0) return [];
      const history = (await conn.query(HISTORY_SQL)) as HistoryRow[];
      return buildRunningJobs(running, history);
    });
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "etl_status_running_jobs_failed",
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return [];
  }
}

/** One `etl_run` row, as much of it as an in-flight estimate needs. */
export type ImportRunRow = {
  source: string;
  status: string;
  startedAt: Date;
  completedAt: Date | null;
};

/**
 * Pure: Scholars' own imports in flight, from `etl_run` rows in start order.
 * A source counts only when its LATEST row is `running` and still inside the
 * task timeout; an older open row is one a killed task left behind, which the
 * board already reports as stopped.
 */
export function buildRunningImports(rows: ImportRunRow[], now: Date): RunningJob[] {
  const bySource = new Map<string, ImportRunRow[]>();
  for (const row of rows) bySource.set(row.source, [...(bySource.get(row.source) ?? []), row]);
  const cutoff = now.getTime() - RUNNING_TIMEOUT_HOURS * 3_600_000;
  const jobs: RunningJob[] = [];
  for (const [source, runs] of bySource) {
    const latest = runs[runs.length - 1];
    if (latest.status !== "running" || latest.startedAt.getTime() <= cutoff) continue;
    const past = runs
      .filter((r) => r.status === "success" && r.completedAt !== null)
      .map((r) => r.completedAt!.getTime() - r.startedAt.getTime())
      .filter((ms) => ms > 0);
    jobs.push({
      source,
      startedAt: latest.startedAt,
      step: null,
      typicalMs: past.length === 0 ? null : median(past),
      basedOn: past.length,
    });
  }
  return jobs;
}

/** Best-effort, like `loadRunningJobs`: any failure is an empty list and one log line. */
export async function loadRunningImports(
  client: EtlStatusClient,
  now: Date = new Date(),
): Promise<RunningJob[]> {
  try {
    const open = await client.etlRun.findMany({
      where: {
        status: "running",
        startedAt: { gt: new Date(now.getTime() - RUNNING_TIMEOUT_HOURS * 3_600_000) },
      },
      select: { source: true },
    });
    if (open.length === 0) return [];
    const rows = await client.etlRun.findMany({
      where: {
        source: { in: [...new Set(open.map((r) => r.source))] },
        startedAt: { gt: new Date(now.getTime() - HISTORY_DAYS * 24 * 3_600_000) },
      },
      orderBy: { startedAt: "asc" },
      select: { source: true, status: true, startedAt: true, completedAt: true },
    });
    return buildRunningImports(rows, now);
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "etl_status_running_imports_failed",
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return [];
  }
}
