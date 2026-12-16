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

export type StepState = "done" | "failed" | "running" | "upcoming";

/** One step of a job that records steps (the ReCiterDB nightly), in run order. */
export type RunningStep = {
  name: string;
  state: StepState;
  /** Set for a step that has started tonight; null for one still to come. */
  startedAt: Date | null;
  /** How long a finished step took tonight; null otherwise. */
  durationMs: number | null;
  /** Median of this step's recent successful runs; null with no history. */
  typicalMs: number | null;
};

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
  /**
   * Tonight's steps so far plus the ones still to come, for jobs that record
   * steps; null for a job that does not.
   */
  steps: RunningStep[] | null;
  /**
   * When the job should finish: from the steps left when it records steps,
   * else start + `typicalMs`. Null with no history to estimate from.
   */
  expectedEndAt: Date | null;
};

/**
 * Past every job's Kubernetes deadline (the longest is 23 h): an open row older
 * than this is an orphan the next start will close, not a run in progress.
 */
const ORPHAN_HOURS = 30;
const HISTORY_DAYS = 60;

/** Epoch ms computed in SQL, never a DATETIME through the driver: same rule as the mapper. */
const epochMs = (col: string) => `TIMESTAMPDIFF(MICROSECOND, '1970-01-01', ${col}) DIV 1000`;

/** Cheap gate: is anything open at all? Most page loads stop here. */
const OPEN_SQL = `SELECT 1 FROM job_run
  WHERE status = 'running' AND step IS NULL AND started_at > UTC_TIMESTAMP() - INTERVAL ${ORPHAN_HOURS} HOUR
  LIMIT 1`;

/** Every row, whole-run and step, of the last 60 days: a few thousand narrow rows. */
const LEDGER_SQL = `SELECT id, job, step, status, ${epochMs("started_at")} AS started_ms,
    ${epochMs("completed_at")} AS completed_ms
  FROM job_run WHERE started_at > UTC_TIMESTAMP() - INTERVAL ${HISTORY_DAYS} DAY
  ORDER BY id`;

export type LedgerRow = {
  id: number;
  job: string;
  step: string | null;
  status: string;
  started_ms: number;
  completed_ms: number | null;
};

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const isGood = (r: LedgerRow) =>
  (r.status === "success" || r.status === "partial") && r.completed_ms !== null;
const lengthMs = (r: LedgerRow) => Number(r.completed_ms) - Number(r.started_ms);

/** The step rows written under one whole-run row: after its id, before the job's next run. */
function stepsOf(rows: LedgerRow[], run: LedgerRow): LedgerRow[] {
  const next = rows.find((r) => r.job === run.job && r.step === null && r.id > run.id);
  return rows.filter(
    (r) =>
      r.job === run.job &&
      r.step !== null &&
      r.id > run.id &&
      (next === undefined || r.id < next.id),
  );
}

/**
 * Pure: tonight's steps in order, then the steps still to come with how long
 * each usually takes. "Still to come" is the step list of the last finished run
 * on the same weekday, because some steps run only on Sundays.
 * ponytail: a step added or removed since that run shows up one week late; read
 * the step list from run_all.py if that ever matters.
 */
function buildSteps(rows: LedgerRow[], open: LedgerRow, now: number) {
  const tonight = stepsOf(rows, open);
  const finished = rows.filter(
    (r) => r.job === open.job && r.step === null && r.id < open.id && isGood(r),
  );

  const typical = new Map<string, number[]>();
  for (const r of rows) {
    if (r.job !== open.job || r.step === null || r.id > open.id) continue;
    if (r.status !== "success" || r.completed_ms === null) continue;
    typical.set(r.step, [...(typical.get(r.step) ?? []), Math.max(0, lengthMs(r))]);
  }
  const typicalOf = (name: string) => {
    const past = typical.get(name);
    return past === undefined ? null : median(past);
  };

  const weekday = (ms: number) => new Date(Number(ms)).getUTCDay();
  const sameDay = finished.filter((r) => weekday(r.started_ms) === weekday(open.started_ms));
  const template = sameDay.at(-1) ?? finished.at(-1);

  const steps: RunningStep[] = tonight.map((r) => ({
    name: r.step!,
    state: r.status === "running" ? "running" : r.status === "success" ? "done" : "failed",
    startedAt: new Date(Number(r.started_ms)),
    durationMs: r.completed_ms === null ? null : Math.max(0, lengthMs(r)),
    typicalMs: typicalOf(r.step!),
  }));
  const seen = new Set(steps.map((s) => s.name));
  for (const r of template === undefined ? [] : stepsOf(rows, template)) {
    if (seen.has(r.step!)) continue;
    seen.add(r.step!);
    steps.push({
      name: r.step!,
      state: "upcoming",
      startedAt: null,
      durationMs: null,
      typicalMs: typicalOf(r.step!),
    });
  }

  // A job that records no steps (ReCiter-batch): the caller falls back to its whole-run median.
  if (steps.length === 0) return { steps: null, expectedEndAt: null };

  // Time left: the rest of the step in flight, plus the usual length of each step after it.
  let left = 0;
  for (const s of steps) {
    if (s.state === "running") {
      if (s.typicalMs === null) return { steps, expectedEndAt: null };
      left += Math.max(0, s.typicalMs - (now - s.startedAt!.getTime()));
    } else if (s.state === "upcoming") {
      left += s.typicalMs ?? 0;
    }
  }
  return { steps, expectedEndAt: new Date(now + left) };
}

/** Pure: ledger rows (id order) -> one entry per job in flight. */
export function buildRunningJobs(rows: LedgerRow[], now: number): RunningJob[] {
  const jobs = new Map<string, RunningJob>();
  const orphanCutoff = now - ORPHAN_HOURS * 3_600_000;
  for (const row of rows) {
    if (row.step !== null || row.status !== "running" || Number(row.started_ms) <= orphanCutoff)
      continue;
    const source = JOB_SOURCES[row.job];
    if (source === undefined) continue; // a job the board does not know: not guessed at
    // Later id wins: a restart in the same night supersedes the earlier attempt.
    const past = rows
      .filter((h) => h.job === row.job && h.step === null && isGood(h) && lengthMs(h) > 0)
      .map(lengthMs);
    const typicalMs = past.length === 0 ? null : median(past);
    const startedAt = new Date(Number(row.started_ms));
    const { steps, expectedEndAt } = buildSteps(rows, row, now);
    const current = steps?.filter((s) => s.state === "running").at(-1);
    jobs.set(row.job, {
      source,
      startedAt,
      step: current?.name ?? null,
      typicalMs,
      basedOn: past.length,
      steps,
      expectedEndAt:
        steps !== null
          ? expectedEndAt
          : typicalMs === null
            ? null
            : new Date(startedAt.getTime() + typicalMs),
    });
  }
  return [...jobs.values()];
}

export async function loadRunningJobs(now: Date = new Date()): Promise<RunningJob[]> {
  try {
    return await withReciterConnection(async (conn) => {
      const open = (await conn.query(OPEN_SQL)) as unknown[];
      if (open.length === 0) return [];
      const rows = (await conn.query(LEDGER_SQL)) as LedgerRow[];
      return buildRunningJobs(rows, now.getTime());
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
    const typicalMs = past.length === 0 ? null : median(past);
    jobs.push({
      source,
      startedAt: latest.startedAt,
      step: null,
      typicalMs,
      basedOn: past.length,
      steps: null,
      expectedEndAt: typicalMs === null ? null : new Date(latest.startedAt.getTime() + typicalMs),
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
