/**
 * reciterdb `job_run` -> `etl_run`. Guards the rules in the mapper's header:
 * finished rows only, deterministic ids, UTC epoch timestamps, statuses
 * verbatim, and no guessing at a job it does not know.
 */
import { describe, expect, it } from "vitest";
import { JOB_SOURCES, type JobRunRow, buildJobRunWrites } from "../../etl/reciter/job-run-mapper";
import { TRACKED } from "../../lib/etl/freshness-policy";
import { SOURCE_COPY } from "../../lib/edit/etl-source-copy";
import { toSourceRow } from "../../lib/api/etl-status";
import { stepTimeoutSeconds } from "../../lib/etl/duration-margin";
import { buildRunningImports, buildRunningJobs } from "../../lib/api/job-run-live";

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
  const T = Date.UTC(2026, 11, 2, 22, 30);
  const HOUR_S = 3600;

  it("reports an open whole-run row with the median of its past runs", () => {
    const jobs = buildRunningJobs(
      [{ job: "reciter-inst-client", step: null, started_ms: T }],
      [
        { job: "reciter-inst-client", seconds: 13 * HOUR_S },
        { job: "reciter-inst-client", seconds: 16 * HOUR_S },
        { job: "reciter-inst-client", seconds: 15 * HOUR_S },
        { job: "reciterdb", seconds: 3 * HOUR_S },
      ],
    );
    expect(jobs).toEqual([
      {
        source: "ReCiter-batch",
        startedAt: new Date(T),
        step: null,
        typicalMs: 15 * HOUR_S * 1000,
        basedOn: 3,
      },
    ]);
  });

  it("names the step in flight, ignoring a stray step from before this run", () => {
    const jobs = buildRunningJobs(
      [
        { job: "reciterdb", step: "oldStray", started_ms: T - 1000 },
        { job: "reciterdb", step: null, started_ms: T },
        { job: "reciterdb", step: "retrieveNIH", started_ms: T + 60_000 },
      ],
      [],
    );
    expect(jobs).toHaveLength(1);
    expect(jobs[0].step).toBe("retrieveNIH");
    // No history yet: no estimate, rather than a made-up one.
    expect(jobs[0].typicalMs).toBeNull();
  });

  it("keeps the latest attempt of a job and drops jobs the board does not know", () => {
    const jobs = buildRunningJobs(
      [
        { job: "reciterdb", step: null, started_ms: T },
        { job: "reciterdb", step: null, started_ms: T + 5000 },
        { job: "some-new-job", step: null, started_ms: T },
      ],
      [],
    );
    expect(jobs.map((j) => [j.source, j.startedAt.getTime()])).toEqual([
      ["ReCiterDB-nightly", T + 5000],
    ]);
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
