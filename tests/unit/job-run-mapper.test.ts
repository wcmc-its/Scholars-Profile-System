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

  it("tracks every mapped source except the forward-declared inst-client", () => {
    const untracked = Object.values(JOB_SOURCES).filter((s) => TRACKED[s] === undefined);
    expect(untracked).toEqual(["ReCiter-batch"]);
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
