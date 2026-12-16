/**
 * `/edit/etl-status` — the state of every automatic data import, in language a
 * non-technical superuser can act on. Read-only; nothing on this page writes.
 *
 * Superuser, or an ad hoc grant (`canViewDashboard`, `lib/edit/dashboard-access.ts`),
 * re-checked on every GET and never cached — the page is ABOUT
 * freshness, so serving a cached copy would be self-defeating. No feature flag:
 * the gate IS the control, exactly as on `/edit/activity`.
 *
 * Fails soft. If `etl_run` is unreadable the loader throws and we render an
 * honest "unavailable" notice rather than 500ing (the /edit/activity pattern).
 *
 * TRIAGE, not a list. On a normal day all but one or two of the tracked sources
 * are healthy, so a flat table of near-identical green rows buries the one row
 * somebody has to act on. The page therefore leads with a one-glance summary
 * bar, then the rows that need reading as cards, then the healthy rest grouped
 * by cadence (`./running-normally.tsx`, the page's only client island — it owns
 * the filter, the External/Internal switch and hide/show, nothing else).
 */
import { redirect } from "next/navigation";

import { ConsoleShell } from "@/components/edit/console-shell";
import { ForbiddenEditPage } from "@/components/edit/forbidden-edit-page";
import {
  type EtlSourceRow,
  type EtlSourceState,
  type EtlStatusSummary,
  UNREGISTERED_WINDOW_DAYS,
  loadEtlStatus,
  needsAttention,
} from "@/lib/api/etl-status";
import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { canViewDashboard } from "@/lib/edit/dashboard-access";
import { db } from "@/lib/db";
import { logEditDenial } from "@/lib/edit/authz";
import {
  type EtlSourceOrigin,
  sourceDescription,
  sourceLabel,
  sourceOrigin,
  sourceSubject,
  sourceSystem,
  STEP_COPY,
} from "@/lib/edit/etl-source-copy";
import type { Cadence } from "@/lib/etl/freshness-policy";
import { countPendingSlugRequests, isSlugRequestEnabled } from "@/lib/edit/slug-request";
import { countPendingHonors, isHonorsQueueTabVisible } from "@/lib/edit/honor-queue";
import {
  loadRunningImports,
  loadRunningJobs,
  type RunningJob,
  type RunningStep,
} from "@/lib/api/job-run-live";
import { HoverTooltip } from "@/components/ui/hover-tooltip";
import { cn } from "@/lib/utils";

import {
  type NormalGroupKey,
  type NormalRow,
  type NormalSortDir,
  type NormalSortKey,
  RunningNormally,
} from "./running-normally";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Data sync — Scholars Console",
  robots: { index: false, follow: false },
};

const TZ = "America/New_York";

function parts(d: Date, opts: Intl.DateTimeFormatOptions): (t: string) => string {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: TZ, ...opts }).formatToParts(d);
  return (t: string) => p.find((x) => x.type === t)?.value ?? "";
}

/** "Sep 25, 2026 12:57 EDT" — the page's as-of stamp. */
function formatStamp(d: Date): string {
  const get = parts(d, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZoneName: "short",
  });
  return `${get("month")} ${get("day")}, ${get("year")} ${get("hour")}:${get("minute")} ${get("timeZoneName")}`;
}

/**
 * "Sep 25, 03:26" — WCM-local Eastern (DST-aware). The year is added only when
 * it differs from the page's as-of year, so a yearly import last fed in
 * December still reads unambiguously in January.
 */
function formatShort(d: Date | null, now: Date): string {
  if (d === null || Number.isNaN(d.getTime())) return "—";
  const get = parts(d, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const year = get("year");
  const sameYear = year === parts(now, { year: "numeric" })("year");
  return `${get("month")} ${get("day")}${sameYear ? "" : `, ${year}`}, ${get("hour")}:${get("minute")}`;
}

/** An ack's ISO `until` date as "Sep 30" (or "Sep 30, 2027" in another year). */
function formatUntil(until: string, now: Date): string {
  const d = new Date(`${until}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return until;
  const get = parts(d, { year: "numeric", month: "short", day: "numeric" });
  const sameYear = get("year") === parts(now, { year: "numeric" })("year");
  return `${get("month")} ${get("day")}${sameYear ? "" : `, ${get("year")}`}`;
}

/** "3 hours ago" / "12 days ago" — no decimals, no units a reader has to convert. */
function formatAge(ageHours: number | null): string {
  if (ageHours === null) return "never";
  if (ageHours < 1) return "under an hour ago";
  if (ageHours < 48) {
    const h = Math.round(ageHours);
    return `${h} hour${h === 1 ? "" : "s"} ago`;
  }
  const d = Math.round(ageHours / 24);
  return `${d} day${d === 1 ? "" : "s"} ago`;
}

/**
 * How long the newest attempt took, start to finish — `null` when there is no
 * measurement.
 *
 * A zero or NEGATIVE span is not a measurement. Ten sources used to write a
 * single terminal `etl_run` row, leaving `startedAt` to `@default(now())` so it
 * landed on (or a few ms after) `completedAt`. Those writers now record a real
 * start, but the board reads the LATEST row, so each keeps serving a legacy
 * zero until it next runs. "—" is the honest answer for those; a real
 * sub-second run (a reconcile pass with nothing to do) prints as "0.3 sec".
 */
function durationMs(startedAt: Date | null, endedAt: Date | null): number | null {
  if (startedAt === null || Number.isNaN(startedAt.getTime())) return null;
  if (endedAt === null || Number.isNaN(endedAt.getTime())) return null;
  const ms = endedAt.getTime() - startedAt.getTime();
  return ms <= 0 ? null : ms;
}

function formatDuration(startedAt: Date | null, endedAt: Date | null): string {
  if (startedAt !== null && !Number.isNaN(startedAt.getTime()) && endedAt === null) {
    return "still running";
  }
  const ms = durationMs(startedAt, endedAt);
  if (ms === null) return "—";
  if (ms < 950) return ms < 50 ? "<0.1 sec" : `${(ms / 1000).toFixed(1)} sec`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} sec`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} hr` : `${hours} hr ${rest} min`;
}

/** How long this import may go quiet before it counts as late, spelled out. */
function expectedEvery(slaHours: number): string {
  if (slaHours < 48) return `${slaHours} hours`;
  const d = Math.round(slaHours / 24);
  return `${d} days`;
}

const CADENCE_LABEL: Record<Cadence, string> = {
  nightly: "Every night",
  // Reads the same to a superuser ON PURPOSE: the job really does run nightly,
  // and the distinction from `nightly` is only about how long we wait before
  // calling it late (it is mirrored from a system whose run lands after ours).
  // That is a policy detail, not something to make somebody decode in a column.
  "nightly-mirrored": "Every night",
  weekly: "Every week",
  // Same reasoning as "nightly-mirrored" above.
  "weekly-mirrored": "Every week",
  monthly: "Every month",
  annual: "Once a year",
};

/** The "Running normally" group a cadence files under — fastest first. */
const CADENCE_GROUP: Record<Cadence, NormalGroupKey> = {
  nightly: "nightly",
  "nightly-mirrored": "nightly",
  weekly: "weekly",
  "weekly-mirrored": "weekly",
  monthly: "monthly",
  annual: "annual",
};

const GROUP_ADJECTIVE: Record<NormalGroupKey, string> = {
  nightly: "nightly",
  weekly: "weekly",
  monthly: "monthly",
  annual: "yearly",
};

const STATE_LABEL: Record<EtlSourceState, string> = {
  "up-to-date": "Up to date",
  late: "Late",
  failed: "Failed",
  stopped: "Stopped unexpectedly",
  "never-ran": "Never ran",
  "known-issue": "Known issue",
};

/**
 * The three card treatments. Red is a failure, amber is lateness, and an
 * accepted staleness is neutral greige — never green and never red: it is a
 * staleness somebody has already looked at and accepted until a date, and
 * colouring it either way is how a status board starts lying.
 */
type CardKind = "fail" | "late" | "known";

const CARD_KIND: Record<EtlSourceState, CardKind> = {
  failed: "fail",
  stopped: "fail",
  "never-ran": "fail",
  late: "late",
  "known-issue": "known",
  // Only reaches a card when its acknowledgement lapsed (see inAttentionSection).
  "up-to-date": "known",
};

const KIND_STYLE: Record<CardKind, { stripe: string; pill: string }> = {
  fail: { stripe: "bg-destructive", pill: "bg-apollo-red-tint text-destructive" },
  late: { stripe: "bg-apollo-amber", pill: "bg-apollo-amber-tint text-apollo-amber" },
  known: { stripe: "bg-apollo-border-strong", pill: "bg-apollo-surface-2 text-muted-foreground" },
};

/** The worded pill on a card — the status is never carried by colour alone. */
function cardPillLabel(row: EtlSourceRow, now: Date): string {
  if (row.state === "known-issue" && row.ack)
    return `Accepted until ${formatUntil(row.ack.until, now)}`;
  if (row.state === "up-to-date" && row.ackExpired) return "Acceptance lapsed";
  if (row.state === "up-to-date" && row.errorMessage) return "Finished with errors";
  return STATE_LABEL[row.state];
}

const ORIGIN_PREFIX: Record<EtlSourceOrigin, string> = {
  external: "External",
  internal: "Internal",
};

/**
 * "Internal: CdnReconcile" / "External: ASMS" — the raw `etl_run.source` key
 * (what ITS greps when a problem gets reported onward), qualified up front
 * with whether a failure here is this app's own bug or someone else's system.
 * Just the bare key for a source {@link sourceOrigin} hasn't caught up with.
 */
function sourceKeyDisplay(source: string): string {
  const origin = sourceOrigin(source);
  return origin === null ? source : `${ORIGIN_PREFIX[origin]}: ${source}`;
}

/** What a superuser should read, and where to look next, for one card. */
function Explanation({
  row,
  timeoutHours,
  now,
}: {
  row: EtlSourceRow;
  timeoutHours: number;
  now: Date;
}) {
  const note = "text-muted-foreground text-[13px] leading-normal";
  const expired =
    row.ackExpired && row.ack !== undefined ? (
      <p className={cn("m-0", note)}>
        This was accepted as a known issue until {formatUntil(row.ack.until, now)}. That date has
        passed, so it counts against us again.
      </p>
    ) : null;

  if (row.state === "never-ran") {
    // A missing row outranks the acknowledgement — nothing on record is a real
    // gap, not an accepted staleness — but the ack still has to be SAID, or the
    // reader is sent chasing something somebody already decided to live with.
    const accepted =
      row.ackActive && row.ack !== undefined ? (
        <p className={cn("m-0", note)}>
          Somebody has already accepted this until {formatUntil(row.ack.until, now)}:{" "}
          {row.ack.reason}
        </p>
      ) : null;
    return (
      <>
        <p className="m-0">
          Nothing has ever been recorded for this import. Either it stopped before it got this far,
          or it isn&rsquo;t switched on.
        </p>
        {accepted}
        {expired}
      </>
    );
  }

  if (row.state === "failed") {
    return (
      <>
        <p className="m-0">
          The last attempt failed on{" "}
          <span className="whitespace-nowrap">
            {formatShort(row.lastAttemptEndedAt ?? row.lastAttemptStartedAt, now)}
          </span>
          .
        </p>
        {row.errorMessage && (
          <p className={cn("m-0 break-words whitespace-pre-wrap", note)}>{row.errorMessage}</p>
        )}
        {expired}
      </>
    );
  }

  if (row.state === "stopped") {
    return (
      <>
        <p className="m-0">
          Started{" "}
          <span className="whitespace-nowrap">{formatShort(row.lastAttemptStartedAt, now)}</span>{" "}
          and never reported back. Nothing runs longer than {timeoutHours} hours, so this one is
          gone rather than still working.
        </p>
        {expired}
      </>
    );
  }

  if (row.state === "known-issue") {
    return (
      <>
        <p className="m-0">Out of date, already looked at.</p>
        {row.ack && <p className={cn("m-0 break-words", note)}>{row.ack.reason}</p>}
      </>
    );
  }

  if (row.state === "late") {
    return (
      <>
        <p className="m-0">Expected fresh data at least every {expectedEvery(row.slaHours)}.</p>
        {expired}
      </>
    );
  }

  // Up to date, but the last run finished `partial`: say which steps failed.
  return (
    <>
      {row.errorMessage && (
        <>
          <p className="m-0">The last run finished, but part of it failed.</p>
          <p className={cn("m-0 break-words whitespace-pre-wrap", note)}>{row.errorMessage}</p>
        </>
      )}
      {expired}
    </>
  );
}

/**
 * Which section a row belongs in.
 *
 * `needsAttention` is the EXISTING rule and is not re-derived here — it is what
 * the summary bar's failing/late counts and the heartbeat both mean by "wrong".
 * It deliberately says NO to a live acknowledgement, because an ack is precisely
 * the decision that nobody has to chase this today.
 *
 * A row an operator does not have to chase is still a row they have to READ:
 * an acked source is the one line on this page that is neither healthy nor
 * actionable, and filing it into the healthy list is how it gets rediscovered
 * from scratch every month. So the attention SECTION is `needsAttention` OR a
 * live ack — one row wider than the failure count, never narrower. The counts
 * stay untouched: an ack is shown, explained, and still not counted as a failure.
 *
 * `ackActive` is only ever true on a source that is genuinely stale
 * (`gradeSource` sets it from `stale && ack active`), so a healthy source that
 * happens to carry an ack stays in the healthy section where it belongs.
 *
 * `ackExpired` is the case that does NOT follow that rule. `gradeSource` sets it
 * from `state === "expired"` alone, never gated on `stale`, so a source whose
 * data recovered while its ack quietly lapsed grades `up-to-date` and carries a
 * dead acceptance nobody renewed. Without this clause the lapse would be stated
 * nowhere.
 */
function inAttentionSection(row: EtlSourceRow): boolean {
  // A `partial` run is alive, so it is not counted as a failure, but its failed
  // steps still have to be read.
  return needsAttention(row) || row.ackActive || row.ackExpired || row.errorMessage !== null;
}

/** One row that needs reading, with everything a reader needs in one block. */
function AttentionCard({
  row,
  timeoutHours,
  now,
}: {
  row: EtlSourceRow;
  timeoutHours: number;
  now: Date;
}) {
  const description = sourceDescription(row.source);
  const label = sourceLabel(row.source);
  const style = KIND_STYLE[CARD_KIND[row.state]];
  return (
    <li
      className="border-apollo-border-strong bg-apollo-surface grid grid-cols-[4px_minmax(0,1fr)] overflow-hidden rounded-[13px] border sm:grid-cols-[4px_minmax(0,1fr)_auto]"
      data-testid={`etl-status-row-${row.source}`}
      data-state={row.state}
    >
      <div className={style.stripe} aria-hidden="true" data-testid="etl-status-stripe" />
      <div className="flex min-w-0 flex-col gap-1.5 px-[18px] py-3.5">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <h3 className="m-0 text-[15.5px] font-semibold">{label}</h3>
          <span
            className={cn(
              "rounded-full px-2 py-0.5 text-[11.5px] font-semibold tracking-[0.04em] whitespace-nowrap",
              style.pill,
            )}
            data-testid="etl-status-pill"
          >
            {cardPillLabel(row, now)}
          </span>
          {label === row.source ? null : (
            <span
              className="text-muted-foreground font-mono text-xs"
              data-testid="etl-status-source-key"
            >
              {sourceKeyDisplay(row.source)}
            </span>
          )}
        </div>
        {description === null ? null : (
          <p className="text-muted-foreground m-0 text-[13.5px]">{description}</p>
        )}
        <div className="flex flex-col gap-1.5 text-[13.5px] leading-normal">
          <Explanation row={row} timeoutHours={timeoutHours} now={now} />
        </div>
      </div>
      <div className="col-start-2 flex flex-wrap gap-x-3 gap-y-1 px-[18px] pb-3.5 text-[13px] whitespace-nowrap sm:col-start-auto sm:flex-col sm:items-end sm:gap-1 sm:py-3.5 sm:text-right">
        <span className="text-muted-foreground">{CADENCE_LABEL[row.cadence]}</span>
        <span className="font-medium" data-testid="etl-status-last-good">
          {row.lastSuccessAt === null ? "No data" : formatShort(row.lastSuccessAt, now)}
        </span>
        {row.lastSuccessAt === null ? null : (
          <span className="text-muted-foreground">{formatAge(row.ageHours)}</span>
        )}
      </div>
    </li>
  );
}

/**
 * The "Running normally" table's sort keys — header links navigate to
 * `?sort=<key>&dir=<dir>` and the server re-sorts on the way back. Sorting
 * applies inside each cadence group. With no sort chosen, each group reads
 * stalest-first against its own allowance, so the row closest to going late
 * is the first one seen.
 */
const SORT_KEYS: ReadonlyArray<NormalSortKey> = [
  "import",
  "source",
  "freshness",
  "lastGood",
  "duration",
];

function parseSortKey(v: string | undefined): NormalSortKey | null {
  return SORT_KEYS.includes(v as NormalSortKey) ? (v as NormalSortKey) : null;
}

function freshnessFraction(row: EtlSourceRow): number | null {
  return row.ageHours === null ? null : row.ageHours / row.slaHours;
}

/** Comparable value per column. `null` always sorts last, in either direction. */
function sortValue(row: EtlSourceRow, key: NormalSortKey): string | number | null {
  switch (key) {
    case "import":
      return sourceLabel(row.source).toLowerCase();
    case "source":
      // Origin first, then key: the External/Internal badge this column shows
      // is also what sorting it groups by.
      return sourceKeyDisplay(row.source).toLowerCase();
    case "freshness":
      return freshnessFraction(row);
    case "lastGood":
      return row.ageHours;
    case "duration":
      if (row.lastAttemptStartedAt === null) return null;
      // Still running outlasts every finished run — that IS the longest duration.
      if (row.lastAttemptEndedAt === null) return Infinity;
      return durationMs(row.lastAttemptStartedAt, row.lastAttemptEndedAt);
  }
}

function sortRows(rows: EtlSourceRow[], key: NormalSortKey, dir: NormalSortDir): EtlSourceRow[] {
  const sign = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const av = sortValue(a, key);
    const bv = sortValue(b, key);
    if (av === null || bv === null) return av === bv ? 0 : av === null ? 1 : -1;
    if (typeof av === "string" || typeof bv === "string")
      return sign * String(av).localeCompare(String(bv));
    return sign * (av - bv);
  });
}

function toNormalRow(row: EtlSourceRow, now: Date): NormalRow {
  const fraction = freshnessFraction(row);
  return {
    source: row.source,
    label: sourceLabel(row.source),
    description: sourceDescription(row.source),
    origin: sourceOrigin(row.source),
    system: sourceSystem(row.source),
    subject: sourceSubject(row.source),
    group: CADENCE_GROUP[row.cadence],
    lastGood: formatShort(row.lastSuccessAt, now),
    ago: formatAge(row.ageHours),
    fraction,
    freshTip:
      fraction === null
        ? "No good data yet"
        : `${Math.round(Math.min(1, fraction) * 100)}% of the ${expectedEvery(row.slaHours)} allowed before this counts as late`,
    took: formatDuration(row.lastAttemptStartedAt, row.lastAttemptEndedAt),
    tookMs: durationMs(row.lastAttemptStartedAt, row.lastAttemptEndedAt),
  };
}

/** One segment of the summary bar, and its legend entry. */
type Segment = { key: string; n: number; label: string; color: string; href: string };

function SummaryBar({ segments }: { segments: Segment[] }) {
  const shown = segments.filter((s) => s.n > 0);
  return (
    <div className="flex flex-col gap-3" data-testid="etl-status-summary">
      {/* Decoration: the legend below carries every number in words. */}
      <div className="flex h-3 gap-0.5 overflow-hidden rounded-full" aria-hidden="true">
        {shown.map((s) => (
          <div key={s.key} className={s.color} style={{ flex: s.n }} title={`${s.n} ${s.label}`} />
        ))}
      </div>
      <ul className="m-0 flex list-none flex-wrap gap-x-[22px] gap-y-1.5 p-0">
        {shown.map((s) => (
          <li key={s.key}>
            <a
              href={s.href}
              className="inline-flex items-baseline gap-[7px] text-sm hover:underline"
              data-testid={`etl-status-count-${s.key}`}
            >
              <span
                className={cn("size-2.5 self-center rounded-[3px]", s.color)}
                aria-hidden="true"
              />
              <span className="font-semibold tabular-nums">{s.n}</span>
              <span className="text-muted-foreground">{s.label}</span>
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

const ms = (n: number) => formatDuration(new Date(0), new Date(n));

/** One step under a job in flight: what it is (on hover), and its time against its usual. */
function StepLine({ step, now }: { step: RunningStep; now: Date }) {
  const elapsed = step.startedAt === null ? 0 : now.getTime() - step.startedAt.getTime();
  const over = step.state === "running" && step.typicalMs !== null && elapsed > step.typicalMs;
  const usual = step.typicalMs === null ? null : `usually ${ms(step.typicalMs)}`;
  const timing =
    step.state === "running"
      ? `running ${ms(elapsed)}${usual === null ? "" : `, ${usual}`}`
      : step.state === "upcoming"
        ? (usual ?? "no earlier timing")
        : `${ms(step.durationMs ?? 0)}${usual === null ? "" : ` (${usual})`}`;
  const mark = { done: "✓", failed: "✗", running: "●", upcoming: "○" }[step.state];
  const about = STEP_COPY[step.name];
  const name = <span className="font-mono">{step.name}</span>;
  return (
    <li
      className={cn(
        "flex items-baseline gap-2",
        step.state === "upcoming" && "text-muted-foreground",
        step.state === "running" && "font-semibold",
      )}
      data-testid={`etl-status-step-${step.name}`}
      data-state={step.state}
    >
      <span
        aria-label={step.state}
        className={cn("w-3 shrink-0", step.state === "failed" && "text-apollo-maroon")}
      >
        {mark}
      </span>
      {about === undefined ? (
        name
      ) : (
        <HoverTooltip text={about} wide>
          <span tabIndex={0} className="cursor-help underline decoration-dotted underline-offset-2">
            {name}
          </span>
        </HoverTooltip>
      )}
      <span className={cn("font-normal", over ? "text-apollo-amber" : "text-muted-foreground")}>
        {timing}
      </span>
    </li>
  );
}

/** One job in flight: how far along it is against its usual length, and when to expect it. */
function RunningNow({ jobs, now }: { jobs: RunningJob[]; now: Date }) {
  if (jobs.length === 0) return null;
  return (
    <section
      className="flex flex-col gap-2.5"
      id="etl-status-running"
      data-testid="etl-status-running"
      aria-label={`Running now, ${jobs.length} job${jobs.length === 1 ? "" : "s"}`}
    >
      <h2 className="m-0 text-lg font-semibold">Running now</h2>
      <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
        {jobs.map((job) => {
          const elapsed = Math.max(0, now.getTime() - job.startedAt.getTime());
          const end = job.expectedEndAt;
          // With steps, the bar is time so far against time so far plus the steps left;
          // without, against the job's usual length.
          const fraction =
            end === null ? null : elapsed / Math.max(1, end.getTime() - job.startedAt.getTime());
          const over = job.typicalMs !== null && elapsed > job.typicalMs;
          // A job that records steps still has an honest finish time once it runs long.
          const showEnd = end !== null && (job.steps !== null || !over);
          const usual =
            job.typicalMs === null
              ? null
              : `usually takes ${ms(job.typicalMs)}, from ${job.basedOn} earlier run${job.basedOn === 1 ? "" : "s"}`;
          const finished =
            job.steps?.filter((s) => s.state === "done" || s.state === "failed").length ?? 0;
          return (
            <li
              key={job.source}
              className="border-apollo-border-strong bg-apollo-surface flex flex-col gap-2 rounded-[13px] border px-[18px] py-3.5"
              data-testid={`etl-status-running-${job.source}`}
            >
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h3 className="m-0 text-sm font-semibold">{sourceLabel(job.source)}</h3>
                <span className="text-muted-foreground font-mono text-xs">{job.source}</span>
              </div>
              <div
                className="bg-apollo-surface-2 h-2 overflow-hidden rounded-full"
                role="progressbar"
                aria-label={`${sourceLabel(job.source)} progress`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={
                  fraction === null ? undefined : Math.round(Math.min(1, fraction) * 100)
                }
              >
                {fraction === null ? null : (
                  <span
                    className={cn(
                      "block h-full rounded-full",
                      over ? "bg-apollo-amber" : "bg-apollo-slate",
                    )}
                    style={{ width: `${Math.max(2, Math.min(1, fraction) * 100)}%` }}
                    data-testid="etl-status-running-bar"
                  />
                )}
              </div>
              <p className="text-muted-foreground m-0 text-[13px] leading-normal">
                Started <span className="whitespace-nowrap">{formatShort(job.startedAt, now)}</span>
                , running for {formatDuration(job.startedAt, now)}
                {job.step === null ? "" : `, now on step ${job.step}`}.{" "}
                {end === null ? (
                  "No earlier runs to estimate a finish time from."
                ) : (
                  <>
                    {over ? (
                      <span className="text-foreground">
                        Running longer than usual{showEnd ? ". " : ` (${usual}).`}
                      </span>
                    ) : null}
                    {showEnd ? (
                      <>
                        <span className="text-foreground">
                          Expected to finish around{" "}
                          <span className="whitespace-nowrap">{formatShort(end, now)}</span>
                        </span>
                        {usual === null ? "." : ` (${usual}).`}
                      </>
                    ) : null}
                  </>
                )}
              </p>
              {job.steps === null || job.steps.length === 0 ? null : (
                <details className="text-[13px]" data-testid="etl-status-steps">
                  <summary className="text-muted-foreground cursor-pointer select-none">
                    {finished} of {job.steps.length} steps done
                  </summary>
                  <ol className="m-0 mt-2 flex list-none flex-col gap-1 p-0">
                    {job.steps.map((step) => (
                      <StepLine key={step.name} step={step} now={now} />
                    ))}
                  </ol>
                </details>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function StatusBody({
  summary,
  running,
  sortKey,
  sortDir,
}: {
  summary: EtlStatusSummary;
  running: RunningJob[];
  sortKey: NormalSortKey | null;
  sortDir: NormalSortDir;
}) {
  const now = summary.checkedAt;
  const total = summary.sources.length;
  const attention = summary.sources.filter(inAttentionSection);
  const normal = summary.sources.filter((row) => !inAttentionSection(row));

  // The bar counts FAILURES the way the heartbeat does (needsAttention), and
  // shows accepted rows as their own neutral segment — shown, never counted.
  const failing = attention.filter((r) => needsAttention(r) && r.state !== "late").length;
  const late = attention.filter((r) => needsAttention(r) && r.state === "late").length;
  // Up to date, but the last run finished `partial`: read, not counted as a
  // failure, and not "accepted" either, since nobody acknowledged it.
  const partial = attention.filter(
    (r) => !needsAttention(r) && !r.ackActive && !r.ackExpired,
  ).length;
  const accepted = attention.length - failing - late - partial;
  const segments: Segment[] = [
    {
      key: "failing",
      n: failing,
      label: "failing",
      color: "bg-destructive",
      href: "#etl-status-attention",
    },
    {
      key: "late",
      n: late,
      label: "late",
      color: "bg-apollo-amber",
      href: "#etl-status-attention",
    },
    {
      key: "accepted",
      n: accepted,
      label: accepted === 1 ? "known issue, accepted" : "known issues, accepted",
      color: "bg-apollo-border-strong",
      href: "#etl-status-attention",
    },
    {
      key: "partial",
      n: partial,
      label: "finished with errors",
      color: "bg-apollo-border-strong",
      href: "#etl-status-attention",
    },
    {
      key: "normal",
      n: normal.length,
      label: "running normally",
      color: "bg-apollo-slate",
      href: "#etl-status-normal",
    },
  ];

  // Everything in `normal` is up to date by construction, so the FRESHEST of them
  // is trivially fresh and says nothing. The OLDEST is the informative one: it is
  // the worst case in the healthy set, so "nothing here is staler than X" is a
  // real statement about whether the chain has converged.
  const oldestHealthy = normal.reduce<EtlSourceRow | null>(
    (worst, row) =>
      row.ageHours !== null && (worst === null || row.ageHours > (worst.ageHours ?? -Infinity))
        ? row
        : worst,
    null,
  );
  const summaryLine =
    normal.length === 0
      ? "Nothing else to report: every import is listed above."
      : `All ${normal.length} up to date.` +
        (oldestHealthy === null
          ? ""
          : ` Oldest data: ${sourceLabel(oldestHealthy.source)}, ${formatAge(oldestHealthy.ageHours)} (${GROUP_ADJECTIVE[CADENCE_GROUP[oldestHealthy.cadence]]}).`);

  const ordered =
    sortKey === null ? sortRows(normal, "freshness", "desc") : sortRows(normal, sortKey, sortDir);

  return (
    <>
      <p className="text-muted-foreground m-0 mt-1.5 max-w-[86ch] text-[14.5px] leading-normal">
        Every automatic data import that keeps profiles current, as of{" "}
        <span className="whitespace-nowrap">{formatStamp(summary.checkedAt)}</span>. Read-only:
        nothing here can be restarted. If a row needs attention, contact ITS Support with the
        import&rsquo;s name.
      </p>

      <div className="mt-6 flex flex-col gap-6">
        <SummaryBar segments={segments} />

        <RunningNow jobs={running} now={now} />

        <section
          className="flex flex-col gap-2.5"
          id="etl-status-attention"
          data-testid="etl-status-attention"
          aria-label={`Needs attention, ${attention.length} of ${total} imports`}
        >
          <h2 className="m-0 text-lg font-semibold">Needs attention</h2>
          {attention.length === 0 ? (
            <p className="text-muted-foreground m-0 text-sm" data-testid="etl-status-headline">
              Nothing needs attention. All {total} imports are up to date.
            </p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
              {attention.map((row) => (
                <AttentionCard
                  key={row.source}
                  row={row}
                  timeoutHours={summary.runningTimeoutHours}
                  now={now}
                />
              ))}
            </ul>
          )}
        </section>

        {summary.unregistered.length === 0 ? null : (
          <section
            className="flex flex-col gap-2.5"
            data-testid="etl-status-unregistered"
            aria-label={`Not registered, ${summary.unregistered.length} imports`}
          >
            <h2 className="m-0 text-lg font-semibold">Not registered</h2>
            <p className="text-muted-foreground m-0 max-w-[86ch] text-sm">
              These imports ran in the last {UNREGISTERED_WINDOW_DAYS} days but are not on this
              page&rsquo;s list, so nothing checks whether they are up to date. Contact ITS Support
              with the name so they can be added.
            </p>
            <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
              {summary.unregistered.map((u) => (
                <li key={u.source} data-testid={`etl-status-unregistered-${u.source}`}>
                  <span className="font-mono">{u.source}</span>
                  <span className="text-muted-foreground">
                    {" "}
                    · last ran {formatShort(u.lastStartedAt, now)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <RunningNormally
          rows={ordered.map((row) => toNormalRow(row, now))}
          summaryLine={summaryLine}
          sortKey={sortKey}
          sortDir={sortDir}
        />
      </div>
    </>
  );
}

export default async function EtlStatusPage({
  searchParams,
}: {
  searchParams?: Promise<{ sort?: string; dir?: string }>;
}) {
  const sp = (await searchParams) ?? {};
  const sortKey = parseSortKey(sp.sort);
  const sortDir: NormalSortDir = sp.dir === "desc" ? "desc" : "asc";

  const session = await getEffectiveEditSession();
  if (!session) {
    redirect("/api/auth/saml/login?return=/edit/etl-status");
  }
  if (!(await canViewDashboard(session, "etl-status"))) {
    logEditDenial({
      actorCwid: session.cwid,
      targetCwid: "etl-status",
      path: "/edit/etl-status",
      reason: "not_superuser_get",
    });
    return (
      <ConsoleShell
        active="etl-status"
        session={session}
        pendingSlugRequests={null}
        pendingHonors={null}
      >
        <ForbiddenEditPage session={session} />
      </ConsoleShell>
    );
  }

  let pendingSlugRequests: number | null = null;
  let pendingHonors: number | null = null;
  let summary: EtlStatusSummary | null = null;
  let running: RunningJob[] = [];
  let unavailable = false;
  // The two tab-badge counts read the SAME database as etl_run, so they need their
  // own fail-soft boundary: left unguarded, a DB outage 500s the one page an
  // operator opens precisely when the database is unhappy. They get a SEPARATE
  // try from the board on purpose — a badge is decoration, and losing it must not
  // blank the status table when etl_run itself reads fine.
  try {
    pendingSlugRequests = isSlugRequestEnabled() ? await countPendingSlugRequests(db.read) : null;
    pendingHonors = isHonorsQueueTabVisible(session) ? await countPendingHonors(db.read) : null;
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "etl_status_badge_count_failed",
        path: "/edit/etl-status",
        error: err instanceof Error ? err.message : String(err),
      }),
    );
  }

  try {
    // The in-flight jobs are an extra: loadRunningJobs never throws, so it cannot
    // take the board down with it.
    let own: RunningJob[];
    let cluster: RunningJob[];
    [summary, own, cluster] = await Promise.all([
      loadEtlStatus(db.read),
      loadRunningImports(db.read),
      loadRunningJobs(),
    ]);
    running = [...own, ...cluster];
  } catch (err) {
    unavailable = true;
    console.error(
      JSON.stringify({
        event: "etl_status_read_failed",
        path: "/edit/etl-status",
        error: err instanceof Error ? err.message : String(err),
      }),
    );
  }

  return (
    <ConsoleShell
      active="etl-status"
      session={session}
      pendingSlugRequests={pendingSlugRequests}
      pendingHonors={pendingHonors}
    >
      <h1 className="m-0 text-[30px] leading-tight font-semibold tracking-[-0.01em]">Data sync</h1>
      {unavailable ? (
        <p className="text-muted-foreground mt-8" data-testid="etl-status-unavailable">
          Import status is temporarily unavailable. Please try again later or contact ITS Support if
          this persists.
        </p>
      ) : (
        <StatusBody summary={summary!} running={running} sortKey={sortKey} sortDir={sortDir} />
      )}
    </ConsoleShell>
  );
}
