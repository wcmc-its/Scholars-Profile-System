/**
 * ETL data-freshness heartbeat — #595.
 *
 * Run via `npm run etl:freshness`. Reads the `etl_run` audit table and asserts
 * that every tracked source has a SUCCESSFUL run within its cadence SLA. Exit 0
 * when all tracked sources are fresh; exit 1 (with a per-source report on
 * stderr) when one or more are stale, or when the check itself errors.
 *
 * Why this exists alongside the Step Functions alarms (EtlStack D4):
 *   - `sps-etl-<cadence>-status`  (ExecutionsFailed > 0) catches a step that
 *     THROWS.
 *   - `sps-etl-<cadence>-cadence` (ExecutionsStarted < 1, treatMissingData
 *     BREACHING) catches a schedule that never FIRES.
 *   Neither sees **green-but-stale**: an execution that reports success while a
 *   source's data did not actually refresh (an empty upstream fetch that does
 *   not error, a source quietly dropped from the cadence, a partial run whose
 *   `etl_run` success row is now old). This check closes that gap by alarming
 *   on the SEMANTIC outcome — "is each source's data actually fresh?" — rather
 *   than on whether a job process exited 0.
 *
 * Delivery path (no new alarm/IAM): this runs as the single step of the
 * `scholars-heartbeat-<env>` state machine. A non-zero exit surfaces as
 * States.TaskFailed -> the existing `sps-etl-heartbeat-status-<env>` alarm ->
 * `etl-failures-<env>` -> on-call relay -> Teams. The detailed per-source
 * breakdown below lands in the heartbeat's CloudWatch log
 * (`/aws/ecs/sps-etl-<env>`), which the operator opens from the alert.
 *
 * Tracked sources + SLAs are derived from the cadence definitions in
 * cdk/lib/etl-stack.ts and live in `lib/etl/freshness-policy.ts` — extracted so
 * the `/edit/etl-status` console page can grade the same sources by the same
 * rules without importing THIS module, which runs `main()` and disconnects both
 * Prisma clients on import. Every deployed cadence step writes an `etl_run` row
 * (the stragglers — search:index, revalidate, the weekly grant enrichers, the
 * COI-statements backfill — were wrapped in `withEtlRun` by the
 * reliability-audit PR-4). A source seen in `etl_run` in the last 30 days but
 * absent from both TRACKED and UNSCHEDULED is logged as `WARN unregistered`
 * (warn tier, sps-warn-<env>); it never sets the exit code.
 * Entries with an `envs` list are only checked in those envs — the cadences
 * genuinely differ per env (InfoEd is excluded from the staging nightly over
 * the 10.20/16 CIDR overlap; MeshAnchor is staging-only until its soak signs
 * off). The env comes from SCHOLARS_ENV (EtlStack container env); when it is
 * unset (local runs, pre-SCHOLARS_ENV deploys) env-scoped entries are skipped
 * rather than false-alarmed.
 */
import { db } from "@/lib/db";
import { freshnessAnchor } from "@/lib/etl/freshness-anchor";
import { UNREGISTERED_WINDOW_DAYS, findUnregistered } from "@/lib/api/etl-status";
import {
  type SourceStatus,
  TRACKED,
  UNREGISTERED_WARN_MARKER,
  ackState,
  gradeSource,
  isTrackedInEnv,
  liveStatusWhere,
} from "@/lib/etl/freshness-policy";
import {
  MARGIN_WARN_FRACTION,
  MARGIN_WARN_MARKER,
  RETRY_WARN_MARKER,
  type MarginResult,
  type RetryResult,
  gradeDurationMargin,
  gradeRetries,
  marginWindowStart,
  stepTimeoutSeconds,
} from "@/lib/etl/duration-margin";

async function evaluate(now: number): Promise<SourceStatus[]> {
  const env = process.env.SCHOLARS_ENV;
  const out: SourceStatus[] = [];
  for (const [source, spec] of Object.entries(TRACKED)) {
    if (!isTrackedInEnv(spec, env)) {
      console.log(
        `[freshness] skip  ${source.padEnd(22)} (env-scoped to ${spec.envs?.join("/")}; ` +
          `SCHOLARS_ENV=${env ?? "unset"})`,
      );
      continue;
    }
    // Most recent SUCCESSFUL run for this source (a 'running'/'failed' row does
    // not advance freshness). Age anchors on the producer's manifestGeneratedAt
    // when present, NOT completedAt: a sha256 short-circuit stamps a fresh
    // completedAt but the S3 artifact is unchanged, so completedAt would let a
    // frozen producer read as fresh (§2.1). Sources with no S3 manifest fall
    // back to completedAt via freshnessAnchor().
    const last = await db.read.etlRun.findFirst({
      where: { source, status: liveStatusWhere(spec), completedAt: { not: null } },
      orderBy: { completedAt: "desc" },
      select: { completedAt: true, manifestGeneratedAt: true },
    });
    if (ackState(spec.ack, now) === "invalid") {
      console.warn(
        `[freshness] WARN  ${source}: ack.until "${spec.ack?.until}" is not a parseable ` +
          `date — ignoring the ack and grading this source normally.`,
      );
    }
    out.push(gradeSource(source, spec, freshnessAnchor(last, spec.anchorOnRun), now));
  }
  return out;
}

/**
 * #2190 — per-step duration margin. For every tracked source with an SPS
 * timeout, grade every `etl_run` row started in its cadence window against that
 * timeout (see lib/etl/duration-margin.ts). WARN tier: a breach is logged as a
 * `[freshness] WARN margin` line and never sets the exit code — nothing has
 * failed yet, and the exit code is reserved for staleness, which alarms via
 * `sps-etl-heartbeat-status-<env>`. The WARN line itself reaches
 * `sps-warn-<env>` through a metric filter + alarm in ObservabilityStack.
 *
 * The retry-storm signal (gradeRetries) grades the SAME rows: its window (one
 * cadence interval) sits inside the margin window (one SLA), so it costs no
 * extra query.
 */
async function evaluateMargins(
  now: number,
): Promise<{ margins: MarginResult[]; retries: RetryResult[] }> {
  const env = process.env.SCHOLARS_ENV;
  const margins: MarginResult[] = [];
  const retries: RetryResult[] = [];
  for (const [source, spec] of Object.entries(TRACKED)) {
    if (!isTrackedInEnv(spec, env)) continue;
    const timeoutSeconds = stepTimeoutSeconds(source);
    if (timeoutSeconds === null) continue;
    const rows = await db.read.etlRun.findMany({
      where: { source, startedAt: { gte: marginWindowStart(spec.cadence, now) } },
      select: { startedAt: true, completedAt: true, status: true },
    });
    margins.push(gradeDurationMargin(source, timeoutSeconds, rows, now));
    const retry = gradeRetries(source, spec.cadence, timeoutSeconds, rows, now);
    if (retry !== null) retries.push(retry);
  }
  return { margins, retries };
}

function fmtAge(ageHours: number | null): string {
  if (ageHours === null) return "never";
  if (ageHours < 48) return `${ageHours.toFixed(1)}h`;
  return `${(ageHours / 24).toFixed(1)}d`;
}

/**
 * The nightly SLA is 30h, and `(30/24).toFixed(0)` printed it as "1d" — so the
 * log read `last_success=29.5h sla=1d`, which looks like a guard that is
 * ignoring its own threshold. It was correct; the label was not. Print hours
 * below 48 so the number shown is the number compared.
 */
function fmtSla(slaHours: number): string {
  return slaHours < 48 ? `${slaHours}h` : `${(slaHours / 24).toFixed(0)}d`;
}

async function main(): Promise<void> {
  // A single timestamp for the whole pass so all ages are comparable.
  const now = Date.now();
  const statuses = await evaluate(now);

  // Report every tracked source, freshest-relevant first (stale on top).
  const ordered = [...statuses].sort((a, b) => {
    if (a.stale !== b.stale) return a.stale ? -1 : 1;
    return (b.ageHours ?? Infinity) - (a.ageHours ?? Infinity);
  });
  console.log(`[freshness] checked ${statuses.length} tracked sources @ ${new Date(now).toISOString()}`);
  for (const s of ordered) {
    const mark = s.acknowledged ? "ACK" : s.stale ? "STALE" : "ok";
    console.log(
      `[freshness] ${mark.padEnd(5)} ${s.source.padEnd(22)} cadence=${s.cadence.padEnd(7)} ` +
        `last_success=${fmtAge(s.ageHours)} sla=${fmtSla(s.slaHours)} ` +
        `(${s.lastSuccessAt?.toISOString() ?? "none"})`,
    );
    // An ack is never silent: whoever reads this must be able to see what was
    // suppressed, why, and when it stops being suppressed, without opening the
    // source. That is the whole difference between an ack and a blind spot.
    if (s.acknowledged && s.ack !== undefined) {
      console.log(`[freshness]       acknowledged until ${s.ack.until} — ${s.ack.reason}`);
    }
    // An ack outliving its usefulness is clutter that will one day suppress a
    // real regression, so say so while the source is healthy and it is free to
    // remove.
    if (!s.stale && s.ack !== undefined) {
      console.log(
        `[freshness]       NOTE ack on ${s.source} is no longer needed (source is within SLA) — remove it`,
      );
    }
  }

  // A source that ran recently but is in neither TRACKED nor UNSCHEDULED is a
  // scheduled job nobody registered: nothing grades its freshness. WARN tier,
  // like margin: the marker is counted into sps-warn-<env> (ObservabilityStack)
  // and never sets the exit code. Same list /edit/etl-status shows.
  const unregistered = await findUnregistered(db.read, now);
  for (const u of unregistered) {
    console.warn(
      `[freshness] ${UNREGISTERED_WARN_MARKER} ${u.source}: last ran ` +
        `${u.lastStartedAt.toISOString()} but is not in TRACKED or UNSCHEDULED ` +
        `(lib/etl/freshness-policy.ts) — register it so its freshness is graded`,
    );
  }
  console.log(
    `[freshness] unregistered: ${unregistered.length} source(s) ran in the last ` +
      `${UNREGISTERED_WINDOW_DAYS}d without being registered (warn tier, sps-warn)`,
  );

  const { margins, retries } = await evaluateMargins(now);
  const breaches = margins.filter((m) => m.level !== "ok");
  for (const m of breaches) {
    const w = m.worst!;
    // The marker is what the sps-etl-duration-margin-<env> metric filter counts
    // (ObservabilityStack) -- print it via the constant, never retyped.
    console.warn(
      `[freshness] ${MARGIN_WARN_MARKER} ${m.source}: ${m.level.toUpperCase()} — run started ` +
        `${w.startedAt.toISOString()} (${w.status}${w.open ? ", no completedAt" : ""}) took ` +
        `${Math.round(w.durationSeconds)}s = ${Math.round((m.fraction ?? 0) * 100)}% of its ` +
        `${m.timeoutSeconds}s timeout` +
        (w.open && m.level === "over"
          ? " — never closed its row, so it was likely killed at the timeout"
          : ""),
    );
  }
  console.log(
    `[freshness] margin: ${margins.length} sources checked against their step timeout, ` +
      `${breaches.length} at or over ${Math.round(MARGIN_WARN_FRACTION * 100)}% (warn tier, sps-warn)`,
  );

  // #2190 -- retry storms. Each Step Functions retry is a fresh task and a fresh
  // etl_run row, so a step that timed out and was retried is several rows in
  // one window even when its last attempt went green. WARN tier, like margin:
  // logged under RETRY_WARN_MARKER (counted into sps-warn-<env>), never sets
  // the exit code.
  const storms = retries.filter((r) => r.flagged);
  for (const r of storms) {
    console.warn(
      `[freshness] ${RETRY_WARN_MARKER} ${r.source}: ${r.runs} runs in the last ` +
        `${r.windowHours}h, ${r.unclean} not clean (${r.statuses.join(" -> ")}) — ` +
        `retried or re-run; each attempt costs up to its step timeout`,
    );
  }
  console.log(
    `[freshness] retries: ${retries.length} sources checked for repeat runs in one window, ` +
      `${storms.length} retried (warn tier, sps-warn)`,
  );

  const acked = statuses.filter((s) => s.acknowledged);
  const stale = statuses.filter((s) => s.stale && !s.acknowledged);
  if (stale.length > 0) {
    const summary = stale
      .map((s) => {
        const expired = s.ackExpired ? ` [ack expired ${s.ack?.until}]` : "";
        return `${s.source} (${fmtAge(s.ageHours)} > ${fmtSla(s.slaHours)})${expired}`;
      })
      .join(", ");
    // stderr so it stands out in the log; the non-zero exit drives the alarm.
    console.error(
      `[freshness] FAIL — ${stale.length} stale source(s): ${summary}` +
        (acked.length > 0 ? ` (${acked.length} acknowledged, not counted)` : ""),
    );
    process.exitCode = 1;
    return;
  }
  console.log(
    `[freshness] OK — all tracked sources within SLA` +
      (acked.length > 0
        ? `, ${acked.length} acknowledged (${acked.map((s) => s.source).join(", ")})`
        : ""),
  );
}

main()
  .catch((err) => {
    console.error("[freshness] ERROR —", err);
    process.exitCode = 1;
  })
  .finally(() => {
    void db.write.$disconnect();
    void db.read.$disconnect();
  });
