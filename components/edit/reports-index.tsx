/**
 * `/edit/reports` — the reports index (Reports Index redesign, 2026-09-25;
 * mockup `More Reports/Reports Index Redesign.dc.html`). One list, grouped by
 * the unit each report covers, for every viewer: it replaced the three
 * renderings of the Reports IA redesign (2026-08-14) — the single-unit table
 * (`3a`), the per-unit bands (`1a`) and the superuser's filter-rail table
 * (`2a`).
 *
 * Each unit carries its OWN report catalog (`reports`, `perReport`) — a
 * center's six reports and a department/division/core's two (Publications,
 * NIH-funded pubs) are different lists (`REPORT_NUMBERS_BY_KIND`,
 * `lib/edit/cancer-center-reports.ts`). The pseudo-units (`everyone`:
 * reports 8 and 24-28, `institution`: reports 9, 14 and the superuser ones,
 * `program`: report 7) have no org unit behind them.
 *
 * A row is a whole-row link card: '#N', name, summary, a meta line (who can
 * open it, as plain text the page computes with `accessSummary` — the same
 * string source as the report header's badge, so only the string, never the
 * grant rows behind "+ N others", reaches the client — and the data label)
 * and a chevron. A report with no
 * data yet stays listed as a muted, non-link row reading "No data yet", so a
 * unit's report count never varies night to night and a broken ETL is visible.
 * "In progress" means NCI Table 2A has rows left to review, nothing else.
 * Access is managed from the report's own Edit details sheet, never here.
 *
 * A long group opens with its main reports (`MAIN_REPORTS`) and folds the rest
 * under "More reports (N)", whose closed row still names them. The list is
 * fixed, set from 90 days of visits (2026-10 to 2026-12), so rows don't move
 * between visits. Search and In progress skip the fold: every match shows.
 *
 * Filters (search, scope, In progress) run in memory over the props — the
 * list is server-bounded — and are mirrored into the URL (`q`, `scope`,
 * `review=1`) with `history.replaceState`, so a shared link reproduces the
 * view. A global viewer (superuser / comms steward) sees every department,
 * division and core; those stay off under "All" (their own segments show
 * them) unless a search is typed, which reaches every unit — or unless they
 * are ALL there is, when hiding them would open on an empty list.
 *
 * Every unit of a kind is ONE group (`unitOptions`: "Centers", "Departments",
 * "Divisions", "Cores" — core reports index picker, 2026-09-28, #2857; the
 * other kinds, #2856) with a "Viewing" picker in its header; the most recent
 * pick rides the URL as `?center=<code>&kind=<kind>`, like the filters. A
 * superuser's core picker opens with "All cores (N)" (`center=all`): its
 * option lists only the reports that roll up (`onlyReports`: 11–13) and has
 * no profile to edit. No other kind has an "All" option.
 */
"use client";

import * as React from "react";
import Link from "next/link";
import { ChevronDown, ChevronRight, Users } from "lucide-react";

import { UnitPicker } from "@/components/edit/reports/unit-picker";
import {
  REPORTS_INDEX_SCOPES as SCOPES,
  type ReportsIndexScope,
} from "@/lib/edit/reports-index-scope";
import { cn } from "@/lib/utils";

/** Mirrors `ReportableUnitKind` (`lib/edit/cancer-center-reports.ts`) plus the
 *  two pseudo-units. Declared locally: this is a client component, and that
 *  module pulls the server-only reports data layer. */
export type ReportsIndexUnitKind =
  "center" | "department" | "division" | "core" | "program" | "institution" | "everyone";
export type ReportN =
  | 1
  | 2
  | 3
  | 4
  | 5
  | 6
  | 7
  | 8
  | 9
  | 11
  | 12
  | 13
  | 14
  | 15
  | 16
  | 17
  | 18
  | 19
  | 20
  | 21
  | 22
  | 23
  | 24
  | 25
  | 26
  | 27
  | 28
  | 29
  | 30;

const isPseudo = (k: ReportsIndexUnitKind): k is "program" | "institution" | "everyone" =>
  k === "program" || k === "institution" || k === "everyone";

export type ReportsIndexReport = {
  n: ReportN;
  /** The report's CURRENT `report_meta.slug` — its canonical address. */
  slug: string;
  /** The bare report name (`report_meta.name`); the row prints '#N' apart. */
  name: string;
  description: string;
  /** Who can open it: `accessSummary(access).text`
   *  (`lib/edit/report-access-summary.ts`), computed on the server. */
  accessText: string;
};

export type ReportsIndexPerReport = {
  n: ReportN;
  live: boolean;
  /** ISO string (plain-serializable) or null. */
  lastRefreshedAt: string | null;
  /** Report 2 only: the latest import cycle, and its rows awaiting review. */
  reportingCycle?: string | null;
  toReview?: number;
};

export type ReportsIndexUnit = {
  code: string;
  kind: ReportsIndexUnitKind;
  name: string;
  editHref: string;
  reports: ReadonlyArray<ReportsIndexReport>;
  perReport: ReadonlyArray<ReportsIndexPerReport>;
  /** A per-kind group only (Centers / Departments / Divisions / Cores): every
   *  unit of that kind, A–Z. The unit's own `code` / `editHref` / `perReport`
   *  are the selected unit's; the "Viewing" picker swaps them for another
   *  option's. */
  unitOptions?: ReadonlyArray<ReportsIndexUnitOption>;
  /** The reports this unit gets when narrower than its kind's list (a center
   *  with no program taxonomy). Carried onto its picker option. */
  onlyReports?: ReadonlyArray<ReportN>;
};

export type ReportsIndexUnitOption = Pick<
  ReportsIndexUnit,
  "code" | "name" | "editHref" | "perReport"
> & {
  /** The reports this option lists (the rest are hidden): "All cores", or a
   *  center with no program taxonomy. */
  onlyReports?: ReadonlyArray<ReportN>;
};

/** The reports a long group leads with, in order; the rest fold. A kind that is
 *  not here never folds. */
const MAIN_REPORTS: Partial<Record<ReportsIndexUnitKind, ReadonlyArray<ReportN>>> = {
  center: [2, 3, 29, 4],
  institution: [9, 22, 23],
};

/** Split a group's rows into the ones shown and the ones folded. Nothing folds
 *  when the group has no main report, or when it would hide a single row. */
function splitRows(kind: ReportsIndexUnitKind, rows: Row[]): { main: Row[]; more: Row[] } {
  const order = MAIN_REPORTS[kind] ?? [];
  const main = order.flatMap((n) => rows.filter((r) => r.report.n === n));
  const more = rows.filter((r) => !order.includes(r.report.n));
  return main.length > 0 && more.length > 1 ? { main, more } : { main: rows, more: [] };
}

/** Segments that appear only when the viewer has a unit of that kind. */
const OPTIONAL_SCOPES = new Set<string>(["department", "division", "core"]);

/** `/edit/reports/<slug>?center=<code>` — `&kind=` only for a department /
 *  division / core, so a `?center=<centerCode>` bookmark keeps resolving. A
 *  pseudo-unit's report is not unit-scoped: no params at all. */
function reportHref(slug: string, code: string, kind: ReportsIndexUnitKind): string {
  if (isPseudo(kind)) return `/edit/reports/${slug}`;
  const params = new URLSearchParams({ center: code });
  if (kind !== "center") params.set("kind", kind);
  return `/edit/reports/${slug}?${params.toString()}`;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    // Fixed zone so the server render and hydration agree.
    timeZone: "America/New_York",
  });
}

/** The meta line's data label. */
export function dataLabel(n: ReportN, p: ReportsIndexPerReport | undefined): string {
  if (!p?.live) return "No data yet";
  if (n === 1)
    return p.lastRefreshedAt ? `Snapshot · refreshed ${formatDate(p.lastRefreshedAt)}` : "Snapshot";
  if (n === 2 && p.reportingCycle) return `Cycle ${p.reportingCycle}`;
  return "Live data";
}

type Row = {
  unit: ReportsIndexUnit;
  report: ReportsIndexReport;
  live: boolean;
  data: string;
  toReview: number;
  haystack: string;
};

function buildRows(units: ReadonlyArray<ReportsIndexUnit>): Row[] {
  const rows: Row[] = [];
  for (const unit of units) {
    const byN = new Map(unit.perReport.map((p) => [p.n, p]));
    for (const report of [...unit.reports].sort((a, b) => a.n - b.n)) {
      const p = byN.get(report.n);
      const live = p?.live ?? false;
      const pickedName = unit.unitOptions?.find((o) => o.code === unit.code)?.name ?? "";
      rows.push({
        unit,
        report,
        live,
        data: dataLabel(report.n, p),
        toReview: report.n === 2 && live ? (p?.toReview ?? 0) : 0,
        haystack:
          `${report.name} ${report.description} ${unit.name} ${pickedName} #${report.n} ${report.n}`.toLowerCase(),
      });
    }
  }
  return rows;
}

export function ReportsIndex({
  units,
  hideUnderAll = false,
  initialQuery = "",
  initialScope = "all",
  initialReview = false,
}: {
  /** In display order: the page puts the viewer's units first, then the pseudo-units. */
  units: ReadonlyArray<ReportsIndexUnit>;
  /** A global viewer: departments / divisions / cores are off under "All". */
  hideUnderAll?: boolean;
  initialQuery?: string;
  initialScope?: ReportsIndexScope;
  initialReview?: boolean;
}) {
  // Each per-kind group's "Viewing" picker: the page hands the group already
  // on its default unit; picking another swaps in that unit's code (row
  // hrefs), edit link and liveness. `pickedKind` is the group picked last —
  // the one the URL's single `center`/`kind` pair names.
  const [picked, setPicked] = React.useState<Partial<Record<ReportsIndexUnitKind, string>>>(() =>
    Object.fromEntries(units.filter((u) => u.unitOptions).map((u) => [u.kind, u.code])),
  );
  const [pickedKind, setPickedKind] = React.useState<ReportsIndexUnitKind | null>(null);
  const pick = (kind: ReportsIndexUnitKind, code: string) => {
    setPicked((p) => ({ ...p, [kind]: code }));
    setPickedKind(kind);
  };
  const shown = React.useMemo(
    () =>
      units.map((u) => {
        const o = u.unitOptions?.find((c) => c.code === picked[u.kind]);
        if (!o) return u;
        const only = o.onlyReports;
        return {
          ...u,
          code: o.code,
          editHref: o.editHref,
          perReport: o.perReport,
          reports: only ? u.reports.filter((r) => only.includes(r.n)) : u.reports,
        };
      }),
    [units, picked],
  );
  const rows = React.useMemo(() => buildRows(shown), [shown]);
  const kindsPresent = React.useMemo(() => new Set<string>(units.map((u) => u.kind)), [units]);
  const segments = SCOPES.filter(([k]) => !OPTIONAL_SCOPES.has(k) || kindsPresent.has(k));
  // Only a report with an NCI 2A import can have rows to review; a "No data
  // yet" 2A row would show a meaningless "In progress 0".
  const hasReviewable = rows.some((r) => r.report.n === 2 && r.live);
  // Hiding departments / divisions / cores under "All" only makes sense beside
  // something else to show: a global viewer whose rows are all of those kinds
  // would otherwise open on "No reports match" with no filter to clear.
  const hide = hideUnderAll && rows.some((r) => !OPTIONAL_SCOPES.has(r.unit.kind));
  const reviewCount = rows.filter((r) => r.toReview > 0).length;

  const [query, setQuery] = React.useState(initialQuery);
  const [scope, setScope] = React.useState<ReportsIndexScope>(
    segments.some(([k]) => k === initialScope) ? initialScope : "all",
  );
  const [review, setReview] = React.useState(initialReview);

  // Mirror the filters into the URL (the #2792 pattern: a shared link
  // reproduces the view), keeping any other param (`?center=`, `?kind=`).
  React.useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const set = (key: string, value: string | null) =>
      value ? params.set(key, value) : params.delete(key);
    set("q", query.trim() || null);
    set("scope", scope === "all" ? null : scope);
    set("review", review ? "1" : null);
    // The last pick, as the `?center=<code>&kind=<kind>` the page preselects
    // from. Until a pick, whatever `center`/`kind` the URL came with stays.
    const code = pickedKind && picked[pickedKind];
    if (pickedKind && code) {
      params.set("center", code);
      params.set("kind", pickedKind);
    }
    const qs = params.toString();
    window.history.replaceState(null, "", qs ? `?${qs}` : window.location.pathname);
  }, [query, scope, review, picked, pickedKind]);

  const q = query.trim().toLowerCase();
  const inScope = (r: Row, k: ReportsIndexScope) => {
    const kind = r.unit.kind;
    if (k === "all") return !(hide && OPTIONAL_SCOPES.has(kind)) || q !== "";
    return kind === k;
  };
  const matched = rows.filter(
    (r) => (q === "" || r.haystack.includes(q)) && (!review || r.toReview > 0),
  );
  const visible = matched.filter((r) => inScope(r, scope));

  const groups: Array<{ unit: ReportsIndexUnit; rows: Row[] }> = [];
  for (const r of visible) {
    const last = groups[groups.length - 1];
    if (last?.unit === r.unit) last.rows.push(r);
    else groups.push({ unit: r.unit, rows: [r] });
  }

  const clearFilters = () => {
    setQuery("");
    setScope("all");
    setReview(false);
  };

  return (
    <div data-testid="reports-index">
      <div className="mt-6 flex flex-wrap items-center gap-2.5">
        <input
          type="search"
          value={query}
          placeholder="Search reports"
          aria-label="Search reports"
          onChange={(e) => setQuery(e.target.value)}
          className="border-apollo-border-strong bg-apollo-surface h-9 w-full rounded-md border px-3 text-sm sm:w-72"
          data-testid="reports-index-search"
        />
        <div
          role="group"
          aria-label="Scope"
          className="bg-apollo-surface-2 border-apollo-border-strong flex flex-wrap gap-0.5 rounded-lg border p-[3px]"
        >
          {segments.map(([k, label]) => {
            const on = scope === k;
            return (
              <button
                key={k}
                type="button"
                aria-pressed={on}
                onClick={() => setScope(k)}
                className={cn(
                  "rounded-md px-3 py-[5px] text-sm whitespace-nowrap tabular-nums",
                  on
                    ? "bg-apollo-surface text-foreground font-semibold shadow-[var(--apollo-shadow-card)]"
                    : "text-muted-foreground hover:text-foreground",
                )}
                data-testid={`reports-index-scope-${k}`}
              >
                {label} {matched.filter((r) => inScope(r, k)).length}
              </button>
            );
          })}
        </div>
        {(hasReviewable || review) && (
          <button
            type="button"
            aria-pressed={review}
            onClick={() => setReview((v) => !v)}
            className={cn(
              "inline-flex h-9 items-center gap-1.5 rounded-full border px-3 text-sm font-medium whitespace-nowrap",
              review
                ? "bg-apollo-amber border-apollo-amber text-white"
                : "bg-apollo-amber-tint border-apollo-amber-tint-border text-apollo-amber",
            )}
            data-testid="reports-index-review"
          >
            In progress <span className="font-bold tabular-nums">{reviewCount}</span>
          </button>
        )}
      </div>

      {groups.length === 0 ? (
        <div
          className="bg-apollo-surface border-apollo-border text-muted-foreground mt-7 rounded-[var(--apollo-radius-card)] border p-8 text-center text-[15px]"
          data-testid="reports-index-empty"
        >
          {rows.length === 0 ? (
            "No reports to show."
          ) : (
            <>
              No reports match.{" "}
              <button
                type="button"
                onClick={clearFilters}
                className="text-apollo-slate hover:underline"
              >
                Clear filters
              </button>
            </>
          )}
        </div>
      ) : (
        <div className="mt-7 flex flex-col gap-7">
          {groups.map(({ unit, rows: unitRows }) => {
            const { main, more } =
              q === "" && !review ? splitRows(unit.kind, unitRows) : { main: unitRows, more: [] };
            return (
              <section
                // A per-kind group keeps one key across picks, so the picker keeps focus.
                key={unit.unitOptions ? unit.kind : `${unit.kind}:${unit.code}`}
                data-testid={`reports-index-group-${unit.unitOptions ? `${unit.kind}s` : unit.code}`}
              >
                <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 px-1 pb-2.5">
                  <h2 className="text-[17px] font-semibold">{unit.name}</h2>
                  <span className="text-muted-foreground text-[13px]">
                    {unitRows.length} {unitRows.length === 1 ? "report" : "reports"}
                  </span>
                  {unit.unitOptions && unit.unitOptions.length > 1 && !isPseudo(unit.kind) && (
                    <UnitPicker
                      kind={unit.kind}
                      options={unit.unitOptions}
                      value={unit.code}
                      onChange={(code) => pick(unit.kind, code)}
                    />
                  )}
                  {!isPseudo(unit.kind) && unit.editHref && (
                    <Link
                      href={unit.editHref}
                      className="text-muted-foreground hover:text-foreground ml-auto text-xs hover:underline"
                      data-testid={`reports-index-edit-${unit.code}`}
                    >
                      Edit {unit.kind} profile
                    </Link>
                  )}
                </div>
                <div className="bg-apollo-surface border-apollo-border divide-apollo-border divide-y overflow-hidden rounded-[var(--apollo-radius-card)] border shadow-[var(--apollo-shadow-card)]">
                  {main.map((r) => (
                    <ReportRow key={r.report.n} row={r} />
                  ))}
                  {more.length > 0 && <MoreReports rows={more} />}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** The folded tail of a long group: a native disclosure, closed on load. */
function MoreReports({ rows }: { rows: Row[] }) {
  return (
    <details className="group" data-testid="reports-index-more">
      <summary className="bg-apollo-surface-2 hover:bg-apollo-rail focus-visible:outline-apollo-maroon grid cursor-pointer list-none grid-cols-[36px_minmax(0,1fr)_auto] gap-x-3 px-4 py-3.5 focus-visible:outline-2 focus-visible:-outline-offset-2 sm:grid-cols-[44px_minmax(0,1fr)_auto] sm:gap-x-4 sm:px-5 [&::-webkit-details-marker]:hidden">
        <span className="col-start-2">
          <span className="text-[15px] font-semibold">More reports ({rows.length})</span>
          <span className="text-apollo-ink-2 mt-0.5 block text-[13px] group-open:hidden">
            {rows.map((r) => r.report.name).join(", ")}
          </span>
        </span>
        <ChevronDown
          size={18}
          aria-hidden
          className="text-muted-foreground mt-0.5 group-open:rotate-180"
        />
      </summary>
      <div className="divide-apollo-border border-apollo-border divide-y border-t">
        {rows.map((r) => (
          <ReportRow key={r.report.n} row={r} />
        ))}
      </div>
    </details>
  );
}

function ReportRow({ row }: { row: Row }) {
  const { unit, report, live, data, toReview } = row;
  const testId = `reports-index-row-${unit.code}-${report.n}`;
  const body = (
    <>
      <span className="text-muted-foreground pt-0.5 font-mono text-[13px] tabular-nums">
        #{report.n}
      </span>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <span
            className={cn(
              "text-base font-semibold",
              live ? "text-apollo-slate" : "text-muted-foreground",
            )}
          >
            {report.name}
          </span>
          {toReview > 0 && (
            <span
              className="text-apollo-amber bg-apollo-amber-tint border-apollo-amber-tint-border rounded-full border px-2 text-xs font-semibold whitespace-nowrap"
              data-testid={`reports-index-review-pill-${unit.code}`}
            >
              In progress · {toReview} to review
            </span>
          )}
        </div>
        <div
          className={cn(
            "mt-[3px] text-sm leading-normal",
            live ? "text-[#3d3833]" : "text-muted-foreground",
          )}
        >
          {report.description}
        </div>
        <div className="text-muted-foreground mt-2 flex flex-wrap gap-x-4 gap-y-1.5 text-[13px]">
          <span className="inline-flex items-center gap-[5px]" data-testid="reports-index-access">
            <Users size={13} aria-hidden className="shrink-0" />
            {report.accessText}
          </span>
          <span className="whitespace-nowrap" data-testid="reports-index-data">
            {data}
          </span>
        </div>
      </div>
      {live ? (
        <ChevronRight size={18} aria-hidden className="text-muted-foreground mt-0.5" />
      ) : (
        <span aria-hidden />
      )}
    </>
  );
  const grid =
    "grid grid-cols-[36px_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 px-4 py-4 sm:grid-cols-[44px_minmax(0,1fr)_auto] sm:gap-x-4 sm:px-5";
  return live ? (
    <Link
      href={reportHref(report.slug, unit.code, unit.kind)}
      className={cn(
        grid,
        "hover:bg-apollo-page focus-visible:outline-apollo-maroon text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2",
      )}
      data-testid={testId}
    >
      {body}
    </Link>
  ) : (
    // A disabled link (the WAI-ARIA pattern): announced as an unavailable link,
    // not focusable, no href.
    <div className={grid} role="link" aria-disabled="true" data-testid={testId}>
      {body}
    </div>
  );
}
