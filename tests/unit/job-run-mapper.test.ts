/**
 * reciterdb `job_run` -> `etl_run`. Guards the rules in the mapper's header:
 * finished rows only, deterministic ids, UTC epoch timestamps, statuses
 * verbatim, and no guessing at a job it does not know.
 */
import { describe, expect, it } from "vitest";
import { JOB_SOURCES } from "@/lib/etl/job-sources";
import { type JobRunRow, buildJobRunWrites } from "../../etl/reciter/job-run-mapper";
import { TRACKED } from "../../lib/etl/freshness-policy";
import { SOURCE_COPY } from "../../lib/edit/etl-source-copy";
import { toSourceRow } from "../../lib/api/etl-status";
import { stepTimeoutSeconds } from "../../lib/etl/duration-margin";
import { buildRunningImports, buildRunningJobs, type LedgerRow } from "../../lib/api/job-run-live";

const T0 = Date.UTC(2026, 10, 30, 14, 30, 0, 123); // 2026-11-30T14:30:00.123Z
const HOUR = 3_600_000;

function row(over: Partial<JobRunRow> = {}): JobRunRow {
  return {
    id: 1,
    job: "reciterdb",
    status: "success",
    rows_processed: null,
    detail: null,
    started_ms: T0,
    completed_ms: T0 + 3 * HOUR,
    ...over,
  };
}

describe("buildJobRunWrites", () => {
  it("maps a finished run, reading the epoch milliseconds as UTC", () => {
    const { writes, unknownJobs } = buildJobRunWrites([row({ id: 42, rows_processed: 7 })]);
    expect(unknownJobs).toEqual([]);
    expect(writes).toEqual([
      {
        id: "reciterdb-job-run:42",
        source: "ReCiterDB-nightly",
        status: "success",
        startedAt: new Date("2026-11-30T14:30:00.123Z"),
        completedAt: new Date("2026-11-30T17:30:00.123Z"),
        rowsProcessed: 7,
        errorMessage: null,
      },
    ]);
  });

  it("skips a run while it is running and copies it once it has finished", () => {
    const running = row({ id: 5, status: "running", completed_ms: null });
    expect(buildJobRunWrites([running]).writes).toEqual([]);
    const done = buildJobRunWrites([row({ id: 5 })]).writes;
    expect(done.map((w) => [w.id, w.status])).toEqual([["reciterdb-job-run:5", "success"]]);
  });

  it("never copies a stuck running row, even one that somehow carries an end time", () => {
    expect(buildJobRunWrites([row({ status: "running" })]).writes).toEqual([]);
    expect(buildJobRunWrites([row({ completed_ms: null })]).writes).toEqual([]);
  });

  it("passes partial, skipped and failed through verbatim, with the detail", () => {
    const { writes } = buildJobRunWrites([
      row({ id: 1, status: "partial", detail: "failed steps: retrieveNIH" }),
      row({ id: 2, status: "skipped" }),
      row({ id: 3, status: "failed", detail: "exit 1" }),
    ]);
    expect(writes.map((w) => [w.status, w.errorMessage])).toEqual([
      ["partial", "failed steps: retrieveNIH"],
      ["skipped", null],
      ["failed", "exit 1"],
    ]);
  });

  it("drops and reports a job it does not know instead of guessing a source", () => {
    const { writes, unknownJobs } = buildJobRunWrites([
      row({ job: "reciterdb-dev" }),
      row({ job: "reciterdb-dev" }),
      row({ id: 9 }),
    ]);
    expect(unknownJobs).toEqual(["reciterdb-dev"]);
    expect(writes.map((w) => w.id)).toEqual(["reciterdb-job-run:9"]);
  });

  it("fits etl_run.status (VarChar 16) and never ends a run before it starts", () => {
    const [w] = buildJobRunWrites([
      row({ status: "a-very-long-status-word", completed_ms: T0 - 1 }),
    ]).writes;
    expect(w.status).toHaveLength(16);
    expect(w.completedAt.getTime()).toBe(w.startedAt.getTime());
  });
});

describe("job sources are connected to the board", () => {
  it("has page copy for every mapped source", () => {
    for (const source of Object.values(JOB_SOURCES)) expect(SOURCE_COPY[source]).toBeDefined();
  });

  it("grades no mapped source against an SPS step timeout", () => {
    // They run for hours under Kubernetes deadlines; the 4 h step ceiling would
    // warn on every web-seeds and inst-client run.
    for (const source of Object.values(JOB_SOURCES)) expect(stepTimeoutSeconds(source)).toBeNull();
  });

  it("tracks every mapped source", () => {
    const untracked = Object.values(JOB_SOURCES).filter((s) => TRACKED[s] === undefined);
    expect(untracked).toEqual([]);
  });
});

describe("a partial run on the board", () => {
  const spec = TRACKED["ReCiterDB-nightly"];
  const now = T0 + 20 * HOUR;
  const done = new Date(T0 + 3 * HOUR);
  const attempt = (status: string) => ({
    status,
    startedAt: new Date(T0),
    completedAt: done,
    errorMessage: "failed steps: retrieveNIH",
  });

  it("counts as alive for the nightly, and carries the failed step names", () => {
    expect(spec.liveStatuses).toEqual(["success", "partial"]);
    const r = toSourceRow(
      "ReCiterDB-nightly",
      { ...spec, ack: undefined },
      { completedAt: done, manifestGeneratedAt: null },
      attempt("partial"),
      now,
    );
    expect(r.state).toBe("up-to-date");
    expect(r.errorMessage).toBe("failed steps: retrieveNIH");
  });

  it("still hides the detail of a plain success", () => {
    const r = toSourceRow(
      "ReCiterDB-nightly",
      { ...spec, ack: undefined },
      { completedAt: done, manifestGeneratedAt: null },
      attempt("success"),
      now,
    );
    expect(r.errorMessage).toBeNull();
  });
});

describe("jobs in flight (buildRunningJobs)", () => {
  const T = Date.UTC(2026, 11, 2, 22, 30); // a Wednesday
  const MIN = 60_000;
  const DAY = 24 * HOUR;
  let id = 0;
  const r = (
    job: string,
    step: string | null,
    status: string,
    started: number,
    completed: number | null = null,
  ): LedgerRow => ({ id: ++id, job, step, status, started_ms: started, completed_ms: completed });
  /** A finished night: whole row, then its steps back to back. */
  const night = (start: number, steps: [string, number][]): LedgerRow[] => {
    const whole = r("reciterdb", null, "success", start, 0);
    let t = start;
    const rows = steps.map(([name, len]) => r("reciterdb", name, "success", t, (t += len)));
    whole.completed_ms = t;
    return [whole, ...rows];
  };

  it("reports an open whole-run row with the median of its past runs", () => {
    const jobs = buildRunningJobs(
      [
        r("reciter-inst-client", null, "success", T - 3 * DAY, T - 3 * DAY + 13 * HOUR),
        r("reciter-inst-client", null, "success", T - 2 * DAY, T - 2 * DAY + 16 * HOUR),
        r("reciter-inst-client", null, "partial", T - DAY, T - DAY + 15 * HOUR),
        r("reciterdb", null, "success", T - DAY, T - DAY + 3 * HOUR),
        r("reciter-inst-client", null, "running", T),
      ],
      T + HOUR,
    );
    expect(jobs).toEqual([
      {
        source: "ReCiter-batch",
        startedAt: new Date(T),
        step: null,
        typicalMs: 15 * HOUR,
        basedOn: 3,
        steps: null,
        expectedEndAt: new Date(T + 15 * HOUR),
      },
    ]);
  });

  it("names the step in flight, ignoring a stray step from before this run", () => {
    const jobs = buildRunningJobs(
      [
        r("reciterdb", "oldStray", "running", T - 1000),
        r("reciterdb", null, "running", T),
        r("reciterdb", "retrieveNIH", "running", T + MIN),
      ],
      T + 2 * MIN,
    );
    expect(jobs).toHaveLength(1);
    expect(jobs[0].step).toBe("retrieveNIH");
    expect(jobs[0].steps!.map((s) => s.name)).toEqual(["retrieveNIH"]);
    // No history yet: no estimate, rather than a made-up one.
    expect(jobs[0].typicalMs).toBeNull();
    expect(jobs[0].expectedEndAt).toBeNull();
  });

  it("keeps the latest attempt of a job and drops jobs the board does not know", () => {
    const jobs = buildRunningJobs(
      [
        r("reciterdb", null, "running", T),
        r("reciterdb", null, "running", T + 5000),
        r("some-new-job", null, "running", T),
      ],
      T + MIN,
    );
    expect(jobs.map((j) => [j.source, j.startedAt.getTime()])).toEqual([
      ["ReCiterDB-nightly", T + 5000],
    ]);
  });

  it("ignores an open row past the orphan cutoff", () => {
    expect(buildRunningJobs([r("reciterdb", null, "running", T)], T + 31 * HOUR)).toEqual([]);
  });

  it("lists tonight's steps, then the rest from the last same-weekday night, and sums what is left", () => {
    const weekday: [string, number][] = [
      ["a", 10 * MIN],
      ["b", 60 * MIN],
      ["c", 20 * MIN],
    ];
    const rows = [
      ...night(T - 14 * DAY, weekday),
      // Last night (a Tuesday) also ran a Sunday-style extra step: not tonight's template.
      ...night(T - DAY, [...weekday, ["sundayOnly", 30 * MIN]]),
      ...night(T - 7 * DAY, [
        ["a", 20 * MIN],
        ["b", 40 * MIN],
        ["c", 20 * MIN],
      ]),
      r("reciterdb", null, "running", T),
      r("reciterdb", "a", "success", T, T + 12 * MIN),
      r("reciterdb", "b", "running", T + 12 * MIN),
    ];
    const now = T + 32 * MIN; // b has run 20 of its usual 60 min
    const [job] = buildRunningJobs(rows, now);
    expect(job.step).toBe("b");
    expect(job.steps).toEqual([
      {
        name: "a",
        state: "done",
        startedAt: new Date(T),
        durationMs: 12 * MIN,
        typicalMs: 10 * MIN,
      },
      {
        name: "b",
        state: "running",
        startedAt: new Date(T + 12 * MIN),
        durationMs: null,
        typicalMs: 60 * MIN,
      },
      { name: "c", state: "upcoming", startedAt: null, durationMs: null, typicalMs: 20 * MIN },
    ]);
    // 40 min left on b, plus c's usual 20.
    expect(job.expectedEndAt).toEqual(new Date(now + 60 * MIN));
  });

  it("keeps a finish estimate when the step in flight runs past its usual", () => {
    const rows = [
      ...night(T - 7 * DAY, [
        ["a", 10 * MIN],
        ["b", 10 * MIN],
      ]),
      r("reciterdb", null, "running", T),
      r("reciterdb", "a", "running", T),
    ];
    const now = T + 30 * MIN;
    const [job] = buildRunningJobs(rows, now);
    // a is over: nothing left for it, b's usual 10 min still to come.
    expect(job.expectedEndAt).toEqual(new Date(now + 10 * MIN));
    expect(job.steps!.map((s) => s.state)).toEqual(["running", "upcoming"]);
  });
});

describe("Scholars imports in flight (buildRunningImports)", () => {
  const NOW = new Date("2026-12-03T08:00:00Z");
  const at = (iso: string) => new Date(iso);
  const done = (source: string, start: string, end: string) => ({
    source,
    status: "success",
    startedAt: at(start),
    completedAt: at(end),
  });
  const open = (source: string, start: string) => ({
    source,
    status: "running",
    startedAt: at(start),
    completedAt: null,
  });

  it("reports a source whose latest row is running, with its median past duration", () => {
    const jobs = buildRunningImports(
      [
        done("ED", "2026-12-01T07:45:00Z", "2026-12-01T07:55:00Z"),
        done("ED", "2026-12-02T07:45:00Z", "2026-12-02T08:05:00Z"),
        open("ED", "2026-12-03T07:45:00Z"),
      ],
      NOW,
    );
    expect(jobs).toEqual([
      {
        source: "ED",
        startedAt: at("2026-12-03T07:45:00Z"),
        step: null,
        typicalMs: 15 * 60_000,
        basedOn: 2,
        steps: null,
        expectedEndAt: at("2026-12-03T08:00:00Z"),
      },
    ]);
  });

  it("skips an open row a later run superseded, and one past the task timeout", () => {
    const jobs = buildRunningImports(
      [
        open("ED", "2026-12-03T07:00:00Z"),
        done("ED", "2026-12-03T07:30:00Z", "2026-12-03T07:40:00Z"),
        open("ASMS", "2026-12-03T03:00:00Z"),
      ],
      NOW,
    );
    expect(jobs).toEqual([]);
  });
});
