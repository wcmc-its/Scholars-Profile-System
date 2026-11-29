/**
 * `BibliometricsTool` — the client island for the "Bibliometrics" Tools panel
 * (`EDIT_BIBLIOMETRICS`). Fetches the section model from
 * `GET /api/edit/bibliometrics` and renders it. The Download menu's Word and
 * spreadsheet files are the same URL with `format=docx` / `format=xlsx`, so
 * they carry the filters set on screen; its PDF is the page printed.
 * Read-only: nothing here writes.
 */
"use client";

import * as React from "react";
import { ChevronDown, Download, Lock } from "lucide-react";

import {
  CountPanelProvider,
  PaperTitle,
  PanelCount,
  SharedRow,
  type PanelLink,
  type PanelSpec,
} from "@/components/edit/bibliometrics-count-panel";
import { EDIT_PANEL_HEADING_ID } from "@/components/edit/edit-panel";
import { RowCitations, type RowChip } from "@/components/edit/reports/downstream-reach-client";
import { ScholarHoverCard } from "@/components/edit/scholar-hover-card";
import { PubJournal } from "@/components/publication/pub-html";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { PublicationModalProvider } from "@/components/publication/publication-modal";
import { citationIdentifier } from "@/lib/citation";
import { plural } from "@/lib/citations/policy-rollup";
import {
  DOC_NOUN,
  IMPACT_REACH_TYPE,
  NO_SUMMARY_NOTE,
  REACH_GROUP_LIST,
  METRIC_HELP,
  PATENTS_DOWNLOAD_PATH,
  STAGE_FIRST_YEAR,
  STAGE_FOLD_BELOW_PCT,
  UNSTAGED_LABEL,
  UNSTAGED_PANEL,
  UNSTAGED_REASONS,
  bibliometricsQuery,
  citingDocsNote,
  filtersNote,
  stageCoverage,
  isEarlyPercentile,
  listPanel,
  papersFor,
  percentileText,
  reachTableRows,
  unratedNote,
  type BibliometricsFilters,
  type BibliometricsPaper,
  type BibliometricsReach,
  type ImpactKey,
  type BibliometricsReport,
  type BibliometricsStages,
  type CitingLevel,
  type CountKey,
  type UnstagedReason,
} from "@/lib/edit/bibliometrics";
import type { ScholarReach } from "@/lib/edit/downstream-reach-entry";
import type { ReachGroup, ReachType } from "@/lib/edit/downstream-reach-report";
import { TRANSLATIONAL_STAGES, TRANSLATIONAL_STAGE_LABELS, type StageBucket } from "@/lib/translational-stage";

const PATH = "/api/edit/bibliometrics";
const FAILED = "We couldn't load the bibliometrics report just now. Please try again.";

/** One flat section of the single white panel (no card inside the card). */
const SECTION = "flex flex-col gap-3 px-5 pt-7 pb-2 sm:px-7";
const LIGHT_BOX = "bg-apollo-surface-2 rounded-[10px]";
const LINK = "text-apollo-slate hover:underline";
/** Author position: first author amber, co-author and senior two blues
 *  (Paul's pick 11-28 from the mockup's set). Validated with the dataviz
 *  validator on #ffffff: every check passes (lightness band, chroma, CVD
 *  ΔE 20.3, normal-vision ΔE 20.4); co-author is 2.89:1, so the position
 *  table beside the chart and each segment's hover text carry the values. */
const POSITION_FILL = { first: "#a67012", co: "#6f9ad6", senior: "#2d5c9e" } as const;
const OUTPUT_ROWS = [
  ["First author", "first"],
  ["Senior author", "senior"],
  ["Co-author", "co"],
] as const;
const SELECT = "border-apollo-border-strong bg-apollo-surface min-h-9 rounded-md border px-2 text-sm";

export function BibliometricsTool({ entityId }: { entityId: string }) {
  const [filters, setFilters] = React.useState<BibliometricsFilters>({
    authorship: "all",
    yearFrom: null,
    yearTo: null,
  });
  const [report, setReport] = React.useState<BibliometricsReport | null>(null);
  // Kept with the scholar it was loaded for, so one scholar's block is never
  // drawn on another's tab.
  const [loadedReach, setLoadedReach] = React.useState<{ cwid: string; reach: ScholarReach | null } | null>(null);
  const reach = loadedReach?.cwid === entityId ? loadedReach.reach : null;
  const [failed, setFailed] = React.useState(false);
  const query = bibliometricsQuery(entityId, filters);
  const barRef = React.useRef<HTMLElement>(null);
  const [barHeight, setBarHeight] = React.useState(0);
  // The paper list's sticky header sits under the console bar and this bar.
  React.useEffect(() => {
    const el = barRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setBarHeight(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  React.useEffect(() => {
    const ctrl = new AbortController();
    fetch(`${PATH}?${query}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: { report: BibliometricsReport }) => {
        setReport(d.report);
        setFailed(false);
      })
      .catch((err: unknown) => {
        if (!ctrl.signal.aborted) {
          console.error("[bibliometrics] load failed", err);
          setFailed(true);
        }
      });
    return () => ctrl.abort();
  }, [query]);

  // The Downstream reach block depends on the scholar alone: its own request,
  // so the report does not wait for it and a filter change does not repeat it.
  // Any failure leaves the tab without the block.
  React.useEffect(() => {
    const ctrl = new AbortController();
    fetch(`${PATH}?${new URLSearchParams({ cwid: entityId, part: "reach" })}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: { reach?: ScholarReach | null }) => setLoadedReach({ cwid: entityId, reach: d.reach ?? null }))
      .catch(() => {});
    return () => ctrl.abort();
  }, [entityId]);

  // The PDF is the page printed: every folded part prints open, and folds
  // back after.
  React.useEffect(() => {
    let opened: HTMLDetailsElement[] = [];
    const before = () => {
      opened = [...document.querySelectorAll<HTMLDetailsElement>('[data-slot="bibliometrics-tool"] details:not([open])')];
      for (const d of opened) d.open = true;
    };
    const after = () => {
      for (const d of opened) d.open = false;
      opened = [];
    };
    window.addEventListener("beforeprint", before);
    window.addEventListener("afterprint", after);
    return () => {
      window.removeEventListener("beforeprint", before);
      window.removeEventListener("afterprint", after);
    };
  }, []);

  const updated = report
    ? new Date(`${report.asOf}T00:00:00Z`).toLocaleDateString("en-US", {
        year: "numeric",
        month: "long",
        day: "numeric",
        timeZone: "UTC",
      })
    : null;

  return (
    <section
      data-slot="bibliometrics-tool"
      style={{ "--bibliometrics-bar": `${barHeight}px` } as React.CSSProperties}
    >
      {/* The sticky bar: heading, Download and the filters. Phones scroll it
          away (sticky from md up) so it does not eat a small screen. */}
      <header
        ref={barRef}
        className="bg-apollo-surface border-apollo-border z-20 rounded-t-[var(--apollo-radius-card)] border-b px-5 pt-5 pb-4 sm:px-7 md:sticky md:top-14 print:static"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 id={EDIT_PANEL_HEADING_ID} className="text-2xl font-semibold tracking-[-0.01em]">
              Bibliometrics
            </h2>
            <p className="text-apollo-ink-2 mt-0.5 inline-flex items-center gap-1.5 text-[13px]">
              <Lock className="size-3" aria-hidden />
              Locked: calculated from the publications in Scholars.{updated ? ` Updated ${updated}.` : ""}
            </p>
          </div>
          <DownloadMenu query={query} />
        </div>
        {report ? <FilterBar filters={filters} setFilters={setFilters} yearRange={report.yearRange} /> : null}
        {report ? (
          <p className="mt-2 hidden text-[13px] print:block">Filters: {filtersNote(report.filters) ?? "none"}.</p>
        ) : null}
      </header>
      {failed ? (
        <Alert variant="destructive" data-testid="bibliometrics-error" className="mx-5 mt-5 w-auto sm:mx-7">
          <AlertDescription>{FAILED}</AlertDescription>
        </Alert>
      ) : null}
      {report ? (
        // Every paper title opens the publication modal the public pages use:
        // the paper with everything that cites it (guidelines, reports,
        // reviews, trials, patents). Every count of things opens its list in
        // the one side panel, asked for under the filters the report counted.
        <PublicationModalProvider>
          <CountPanelProvider query={bibliometricsQuery(report.scholar.cwid, report.filters)} articles={report.articles}>
            <Report report={report} reach={reach} />
          </CountPanelProvider>
        </PublicationModalProvider>
      ) : failed ? null : (
        <p className="text-muted-foreground px-5 py-6 text-sm sm:px-7">Loading…</p>
      )}
    </section>
  );
}

const DOWNLOADS = [
  ["docx", "Word report", ".docx", "Summary and tables, ready to edit for a dossier or annual review"],
  ["xlsx", "Spreadsheet", ".xlsx", "One tab per section, one row per paper with PMID, DOI and impact counts, plus the citing documents"],
  ["pdf", "PDF", ".pdf", "The page as shown, charts included. Opens the print dialog; choose Save as PDF."],
] as const;
const MENU_ITEM = "hover:bg-apollo-surface-2 focus-visible:bg-apollo-surface-2 block w-full rounded-lg px-3 py-2.5 text-left outline-none";

/** "Download ▾": the Word and spreadsheet files carry the on-screen filters;
 *  the PDF is the page through the print dialog. */
function DownloadMenu({ query }: { query: string }) {
  const [open, setOpen] = React.useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="apollo" className="min-h-10 print:hidden" data-testid="bibliometrics-download">
          <Download className="size-4" aria-hidden />
          Download
          <ChevronDown className="size-4" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={8} className="w-[360px] max-w-[calc(100vw-2rem)] rounded-xl p-1.5">
        <ul className="m-0 list-none p-0">
          {DOWNLOADS.map(([format, label, ext, blurb]) => {
            const body = (
              <>
                <span className="flex justify-between gap-3">
                  <span className="font-medium">{label}</span>
                  <span className="text-apollo-ink-2">{ext}</span>
                </span>
                <span className="text-apollo-ink-2 mt-0.5 block text-[13px]">{blurb}</span>
              </>
            );
            return (
              <li key={format}>
                {format === "pdf" ? (
                  <button
                    type="button"
                    className={MENU_ITEM}
                    data-testid="bibliometrics-download-pdf"
                    onClick={() => {
                      setOpen(false);
                      // After the menu has closed, so it is not in the PDF.
                      setTimeout(() => window.print(), 0);
                    }}
                  >
                    {body}
                  </button>
                ) : (
                  <a
                    href={`${PATH}?${query}&format=${format}`}
                    download
                    className={MENU_ITEM}
                    data-testid={`bibliometrics-download-${format}`}
                    onClick={() => setOpen(false)}
                  >
                    {body}
                  </a>
                )}
              </li>
            );
          })}
        </ul>
        <p className="border-apollo-border text-apollo-ink-2 mx-1.5 mt-1.5 border-t px-1.5 pt-2.5 pb-1.5 text-[13px]">
          Every file uses the current filters and notes the date.
        </p>
      </PopoverContent>
    </Popover>
  );
}

function FilterBar({
  filters,
  setFilters,
  yearRange,
}: {
  /** The controls follow the local choice; the report catches up when its fetch lands. */
  filters: BibliometricsFilters;
  setFilters: React.Dispatch<React.SetStateAction<BibliometricsFilters>>;
  yearRange: BibliometricsReport["yearRange"];
}) {
  const years = yearRange
    ? Array.from({ length: yearRange.max - yearRange.min + 1 }, (_, i) => yearRange.min + i)
    : [];
  return (
    <div className="bg-apollo-surface-2 border-apollo-border-strong mt-4 flex flex-wrap items-center gap-x-7 gap-y-3 rounded-[10px] border px-4 py-2.5 text-sm print:hidden">
      <fieldset className="flex flex-wrap items-center gap-x-3.5">
        <legend className="float-left mr-3.5 font-medium">Authorship</legend>
        {(
          [
            ["all", "All papers"],
            ["lead", "First or senior author only"],
          ] as const
        ).map(([value, label]) => (
          <label key={value} className="inline-flex min-h-11 items-center gap-2">
            <input
              type="radio"
              name="bibliometrics-authorship"
              checked={filters.authorship === value}
              onChange={() => setFilters((f) => ({ ...f, authorship: value }))}
            />
            {label}
          </label>
        ))}
      </fieldset>
      <div className="flex items-center gap-2">
        {(
          [
            ["yearFrom", "Published", "Published from", yearRange?.min],
            ["yearTo", "to", "Published to", yearRange?.max],
          ] as const
        ).map(([key, label, aria, fallback]) => (
          <React.Fragment key={key}>
            <label htmlFor={`bibliometrics-${key}`} className={key === "yearFrom" ? "font-medium" : undefined}>
              {label}
            </label>
            <select
              id={`bibliometrics-${key}`}
              aria-label={aria}
              className={SELECT}
              value={filters[key] ?? fallback ?? ""}
              onChange={(e) => setFilters((f) => ({ ...f, [key]: Number(e.target.value) }))}
            >
              {years.map((y) => (
                <option key={y}>{y}</option>
              ))}
            </select>
          </React.Fragment>
        ))}
      </div>
      <p className="text-apollo-ink-2 ml-auto text-[13px]">
        Every section follows these settings, except figures labelled &ldquo;all publications&rdquo;.
      </p>
    </div>
  );
}

/** A section heading. Every section follows the filters; a figure that does
 *  not says so in its own label ("all publications"). */
function SectionHead({ title }: { title: string }) {
  return <h3 className="text-lg font-semibold">{title}</h3>;
}

function Report({
  report: r,
  reach,
}: {
  report: BibliometricsReport;
  /** The "Downstream reach" block; null when the viewer gets none. */
  reach: ScholarReach | null;
}) {
  const peak = Math.max(1, ...r.output.byYear.map((y) => y.count));
  // An even top, so the middle gridline is a whole number.
  const axisMax = Math.ceil(peak / 2) * 2;
  const thisYear = Number(r.asOf.slice(0, 4));
  return (
    <div className="flex flex-col pb-2" data-testid="bibliometrics-report">
      <SummarySection report={r} reach={reach} />

      <section className={SECTION}>
        <SectionHead title="Output" />
        <div className="flex flex-wrap gap-7">
          <PositionTable report={r} />
          <div className="flex min-w-0 flex-[2_1_360px] flex-col gap-1.5">
            <div className="text-sm font-semibold">
              {r.filters.yearFrom === null && r.filters.yearTo === null
                ? "By year, last 10 years"
                : r.output.byYear.length > 0
                  ? `By year, ${r.output.byYear[0]!.year} to ${r.output.byYear.at(-1)!.year}`
                  : "By year"}
            </div>
            <div className="flex gap-2">
              {/* The y-axis: the top, middle and zero gridlines' values. */}
              <div
                aria-hidden
                className="text-apollo-ink-2 flex h-[150px] flex-col justify-between text-right text-xs leading-none tabular-nums"
              >
                <span className="-mt-1.5">{axisMax}</span>
                <span>{axisMax / 2}</span>
                <span className="-mb-1">0</span>
              </div>
              <div className="min-w-0 flex-1">
                <div
                  role="img"
                  aria-label={`Research articles per year, by author position: ${r.output.byYear.map((y) => `${yearTip(y)}`).join("; ")}`}
                  className="border-apollo-border-strong relative flex h-[150px] items-end gap-2 border-b"
                >
                  <div aria-hidden className="border-apollo-border absolute inset-x-0 top-0 border-t" />
                  <div aria-hidden className="border-apollo-border absolute inset-x-0 top-1/2 border-t" />
                  {r.output.byYear.map((y) => (
                    // Senior at the base, then co-author, then first author on top; a
                    // 2px card-colored gap between segments, rounded only at the top.
                    // ponytail: native `title` tooltips; a styled hover layer if asked.
                    <div
                      key={y.year}
                      title={yearTip(y)}
                      data-testid={`bibliometrics-year-${y.year}`}
                      className="relative flex flex-1 flex-col-reverse gap-[2px] overflow-hidden rounded-t-[4px]"
                      style={{ height: `${(y.count / axisMax) * 100}%` }}
                    >
                      {(["senior", "co", "first"] as const).map((k) =>
                        y[k] > 0 ? (
                          <div
                            key={k}
                            title={`${y.year}, ${OUTPUT_ROWS.find((row) => row[1] === k)![0].toLowerCase()}: ${y[k]}`}
                            style={{ flexGrow: y[k], flexBasis: 0, backgroundColor: POSITION_FILL[k] }}
                          />
                        ) : null,
                      )}
                    </div>
                  ))}
                </div>
                <div className="text-apollo-ink-2 mt-1 flex gap-2 text-xs tabular-nums" data-testid="bibliometrics-year-labels">
                  {r.output.byYear.map((y, i) => (
                    // Every year on a wide screen; every other one on a phone, so they never collide.
                    <span key={y.year} className={`flex-1 text-center whitespace-nowrap ${i % 2 ? "max-sm:invisible" : ""}`}>
                      {y.year}
                      {y.year === thisYear ? "*" : ""}
                    </span>
                  ))}
                </div>
              </div>
            </div>
            {r.output.byYear.at(-1)?.year === thisYear ? (
              <p className="text-apollo-ink-2 text-xs">{thisYear}* is year to date.</p>
            ) : null}
          </div>
        </div>
      </section>

      <DownstreamReach report={r} reach={reach} />

      {r.stages ? <StagesSection stages={r.stages} /> : null}

      <section className={SECTION} data-testid="bibliometrics-papers">
        <SectionHead title="Most impactful papers" />
        {r.papers.rows.length > 0 ? (
          <PapersList report={r} reach={reach} />
        ) : (
          <p className="text-apollo-ink-2 text-sm">No research articles match.</p>
        )}
      </section>

      <section className="px-5 pt-5 pb-5 sm:px-7">
        <details className={`${LIGHT_BOX} group px-4 py-3.5 text-[13px] leading-[1.55]`}>
          <summary className="min-h-6 cursor-pointer list-none text-sm font-semibold [&::-webkit-details-marker]:hidden">
            Definitions and sources{" "}
            <span aria-hidden className="inline-block transition-transform group-open:rotate-90">
              ▸
            </span>
          </summary>
          <div className="mt-2.5 grid max-w-[900px] gap-2">
            {r.definitions.map((d) => (
              <div key={d.text}>
                {d.term ? <span className="font-semibold">{d.term}: </span> : null}
                {d.text}
              </div>
            ))}
          </div>
        </details>
      </section>
    </div>
  );
}

/** The scholar's Publications tab, on the page the tab is on (`/edit` or
 *  `/edit/scholar/<cwid>`): every viewer of this tab has that tab too. */
const PUBLICATIONS_LINK: PanelLink = { href: "?attr=publications", label: "Open in Publications" };

/** The panel for an article list: a summary count, a tile, an author
 *  position, a reach group, or (with `citedBy`) a Downstream reach Articles count. */
function articlesSpec(
  r: BibliometricsReport,
  key: CountKey,
  from: string,
  opts: { citedBy?: ImpactKey; link?: PanelLink | null; papers?: ReturnType<typeof papersFor>; title?: string } = {},
): PanelSpec {
  const papers = opts.papers ?? papersFor(r, key);
  const { noun, note } = listPanel(r, key);
  const ranked = key === "hCore" || key === "h5Core";
  return {
    kind: "articles",
    key: `${from}:${key}`,
    title: opts.title ?? plural(papers.length, noun[0], noun[1]),
    note: opts.citedBy ? `${note} Each with its most notable citing document, as the Downstream reach report picks it.` : note,
    papers,
    citations: ranked,
    sort: ranked ? "cited" : "newest",
    citedBy: opts.citedBy,
    link: opts.link === undefined ? PUBLICATIONS_LINK : opts.link,
  };
}

/** Report 27 for this scholar, filtered to a row's citing type: there when
 *  the viewer gets the reach block. */
function reachLinkOf(reach: ScholarReach | null, key: ImpactKey, view?: "documents"): PanelLink | null {
  const href = reach?.lines.find((l) => l.type === IMPACT_REACH_TYPE[key])?.href;
  return href ? { href: view ? `${href}&view=${view}` : href, label: "Open in the Downstream reach report" } : null;
}

/** What the reach share counts, behind its info mark. */
const reachShareHelp = (reach: BibliometricsReach) =>
  `Research articles in scope cited by at least one of ${reach.phrase}, counted the same way as the Downstream reach report. ` +
  "Systematic reviews are shown but not counted in this share.";

/** The summary sentence and the five tiles; each count opens its list in the panel. */
function SummarySection({ report: r, reach }: { report: BibliometricsReport; reach: ScholarReach | null }) {
  const unrated = unratedNote(r);
  const countOf = (key: CountKey, n: number, from: "summary" | "tiles", className?: string) => (
    <PanelCount
      n={n}
      spec={articlesSpec(r, key, from)}
      testId={`bibliometrics-${from}-count-${key}`}
      className={className}
    />
  );
  const tile = (key: CountKey, n: number) => countOf(key, n, "tiles", "font-semibold");
  const policy = r.reach.types.find((t) => t.type === "policy")!;
  return (
    <section className={`${SECTION} pt-6`}>
      <SectionHead title="Summary" />
      {r.summary.length > 0 ? (
        <p className="max-w-[900px] text-base leading-[1.6]" data-testid="bibliometrics-summary">
          <ScholarHoverCard cwid={r.scholar.cwid}>
            <span>{r.scholar.name}</span>
          </ScholarHoverCard>
          {r.summary.map((parts, i) => (
            <React.Fragment key={i}>
              {" "}
              {parts.map((part, j) =>
                typeof part === "string" ? (
                  <React.Fragment key={j}>{part}</React.Fragment>
                ) : (
                  <React.Fragment key={j}>{countOf(part.list, part.n, "summary")}</React.Fragment>
                ),
              )}
            </React.Fragment>
          ))}
        </p>
      ) : (
        <p className="text-apollo-ink-2 text-sm" data-testid="bibliometrics-no-summary">
          {NO_SUMMARY_NOTE}
        </p>
      )}
      {/* Five tiles in one row once the panel is wide enough (a container
          query, so the rail's width counts), never 4 + 1. */}
      <div className="@container mt-2">
        <div className="grid grid-cols-2 gap-3 @lg:grid-cols-3 @3xl:grid-cols-5" data-testid="bibliometrics-tiles">
          {/* The h-index and h5-index never follow the filters; their labels say so. */}
          <Tile value={tile("hCore", r.metrics.hIndex)} label="h-index, all publications" help={METRIC_HELP.hIndex} />
          <Tile value={tile("h5Core", r.metrics.h5Index)} label="h5-index, last 5 years, all publications" help={METRIC_HELP.h5Index} />
          <Tile
            value={r.metrics.topDecilePct === null ? "n/a" : tile("topDecile", r.metrics.topDecileArticles)}
            share={r.metrics.topDecilePct === null ? undefined : `${r.metrics.topDecilePct}%`}
            label={
              r.metrics.topDecilePct === null
                ? "in NIH top 10%: no article rated yet"
                : `in NIH top 10%, of ${r.metrics.ratedArticles.toLocaleString()} rated (10% expected)`
            }
            help={METRIC_HELP.topDecile}
          />
          {/* The page's main figure: report 27's headline over the articles in scope. */}
          <Tile
            main
            value={
              <PanelCount
                n={r.reach.groups.reach}
                display={r.reach.share}
                spec={articlesSpec(r, "reach", "tiles")}
                testId="bibliometrics-tiles-count-reach"
                className="font-semibold"
              />
            }
            label={`cited by ${r.reach.phrase}`}
            help={reachShareHelp(r.reach)}
          />
          <Tile
            value={
              <PanelCount
                n={r.cited.policy.length}
                spec={articlesSpec(r, "policy", "tiles", { citedBy: "policy", link: reachLinkOf(reach, "policy") })}
                testId="bibliometrics-tiles-count-policy"
                className="font-semibold"
              />
            }
            label="articles cited in guidelines or policy"
            help={policy.definition}
          />
        </div>
      </div>
      {unrated ? <p className="text-apollo-ink-2 text-[13px]">{unrated}</p> : null}
    </section>
  );
}

/** Output by author position: each count opens its articles in the panel. */
function PositionTable({ report: r }: { report: BibliometricsReport }) {
  const row = (key: CountKey, label: React.ReactNode, n: number, strong = false) => (
    <tr key={key} className={strong ? undefined : "border-apollo-border border-b"}>
      <th scope="row" className={`py-2 text-left ${strong ? "font-semibold" : "font-normal"}`}>
        {label}
      </th>
      <td className={`py-2 text-right ${strong ? "font-semibold" : ""}`}>
        <PanelCount
          n={n}
          spec={articlesSpec(r, key, "output")}
          testId={`bibliometrics-output-count-${key}`}
          className={strong ? "font-semibold" : "font-medium"}
        />
      </td>
    </tr>
  );
  return (
    <table className="min-w-0 flex-[1_1_260px] text-sm">
      <caption className="pb-1.5 text-left font-semibold">By author position, all years in range</caption>
      <tbody>
        {OUTPUT_ROWS.map(([label, key]) =>
          row(
            key,
            <>
              <span
                aria-hidden
                className="mr-2 inline-block size-2.5 rounded-[2px] align-[-1px]"
                style={{ backgroundColor: POSITION_FILL[key] }}
              />
              {label}
            </>,
            key === "co" ? r.output.coAuthor : r.output[key],
          ),
        )}
        {row("all", "All research articles", r.output.total, true)}
      </tbody>
    </table>
  );
}


function Tile({
  value,
  share,
  label,
  help,
  main = false,
}: {
  value: React.ReactNode;
  share?: string;
  label: string;
  help?: string;
  /** The page's main figure: outlined in navy. */
  main?: boolean;
}) {
  return (
    <div
      className={`${LIGHT_BOX} px-4 py-3.5 ${main ? "outline-apollo-slate outline-2 -outline-offset-2" : ""}`}
      data-main-figure={main ? "" : undefined}
    >
      <div className="text-[30px] leading-[1.1] font-semibold tabular-nums">
        {value}
        {share ? <span className="text-apollo-ink-2 text-base font-medium"> · {share}</span> : null}
      </div>
      <div className="text-apollo-ink-2 mt-1 text-sm">
        {/* The label itself carries the definition, as the paper columns do. */}
        {help ? <MetricHead label={label} text={help} align="start" /> : label}
      </div>
    </div>
  );
}

type StageKey = StageBucket | UnstagedReason;

/** Research articles by translational stage: coverage first, then the four
 *  stages with bars as long as their shares. Every count opens its papers. */
function StagesSection({ stages }: { stages: BibliometricsStages }) {
  // Coverage among the articles ReCiterAI could stage: the years before it
  // stages are said apart, so they do not read as a gap.
  const { staged, eligible, pct: coverage } = stageCoverage(stages);
  const before = stages.unstaged.before;
  const gaps = eligible - staged;
  const listOf = (k: StageKey) =>
    (UNSTAGED_REASONS as readonly string[]).includes(k)
      ? stages.papers.none.filter((p) => p.reason === k)
      : stages.papers[k as StageBucket];
  const count = (k: StageKey, n: number) => (
    <PanelCount n={n} spec={stageSpec(stages, k, listOf(k))} testId={`bibliometrics-stage-count-${k}`} />
  );
  const reasons = UNSTAGED_REASONS.filter((k) => k !== "before" && stages.unstaged[k] > 0);
  const rows = (
    <div className="overflow-x-auto">
      <div className="min-w-[440px] tabular-nums">
        {TRANSLATIONAL_STAGES.map((k) => {
          const n = stages.counts[k];
          return (
            <React.Fragment key={k}>
              <div className="border-apollo-border grid grid-cols-[minmax(180px,1.2fr)_48px_minmax(120px,2fr)_48px] items-center gap-3.5 border-b py-2.5 text-sm">
                <div>
                  <span className="font-semibold">{k.replace("-", "\u2013")}</span>{" "}
                  {TRANSLATIONAL_STAGE_LABELS[k]}
                </div>
                <div className="text-right">{n > 0 ? count(k, n) : <span className="text-apollo-ink-2">0</span>}</div>
                <div className="bg-apollo-surface-2 h-2 rounded" aria-hidden>
                  <div className="bg-apollo-slate h-2 rounded" style={{ width: `${stages.shares[k]}%` }} />
                </div>
                <div className="text-right font-medium">{stages.shares[k]}%</div>
              </div>
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );
  return (
    <section className={SECTION} data-testid="bibliometrics-stages">
      <SectionHead title="Translational stage" />
      <div
        className="border-apollo-slate-tint-border bg-apollo-slate-tint rounded-lg border px-3.5 py-2.5 text-sm"
        data-testid="bibliometrics-stage-coverage"
      >
        {eligible > 0 ? (
          <span className="font-semibold">
            Staged: {staged.toLocaleString()} of {eligible.toLocaleString()} {eligible === 1 ? "article" : "articles"}{" "}
            published since {STAGE_FIRST_YEAR} ({coverage}%).
          </span>
        ) : (
          <span className="font-semibold">None of these articles is from {STAGE_FIRST_YEAR} on, the years ReCiterAI stages.</span>
        )}
        {staged > 0 && stages.counts.none > 0 ? ` Shares below are of the ${staged.toLocaleString()}.` : ""}
        {/* One line; the reasons wait behind a disclosure. */}
        {gaps > 0 || before > 0 ? (
          <>
            {" "}
            <details className="group inline" data-testid="bibliometrics-stage-why">
              <summary className="text-apollo-slate inline cursor-pointer list-none font-medium [&::-webkit-details-marker]:hidden">
                Why some aren&rsquo;t staged{" "}
                <span aria-hidden className="inline-block transition-transform group-open:rotate-90">
                  ▸
                </span>
              </summary>
              <span className="text-[#3d4a57]">
                {gaps > 0 ? (
                  <>
                    {" "}
                    Not staged:{" "}
                    {reasons.map((k, i) => (
                      <React.Fragment key={k}>
                        {i > 0 ? "; " : ""}
                        {count(k, stages.unstaged[k])} {UNSTAGED_LABEL[k]}
                      </React.Fragment>
                    ))}
                    .
                  </>
                ) : null}
                {before > 0 ? (
                  <>
                    {" "}
                    {count("before", before)} {before === 1 ? "article" : "articles"} published before {STAGE_FIRST_YEAR}{" "}
                    {before === 1 ? "isn't" : "aren't"} staged.
                  </>
                ) : null}
              </span>
            </details>
          </>
        ) : null}
      </div>
      {staged === 0 ? null : coverage < STAGE_FOLD_BELOW_PCT ? (
        // Low coverage: the shares would claim more than they should, so the
        // breakdown starts folded under the coverage line.
        <details className="group" data-testid="bibliometrics-stage-fold">
          <summary className="text-apollo-slate min-h-11 cursor-pointer list-none py-2.5 text-sm font-medium [&::-webkit-details-marker]:hidden">
            Show the breakdown of the {staged.toLocaleString()} staged{" "}
            {staged === 1 ? "article" : "articles"}{" "}
            <span aria-hidden className="inline-block transition-transform group-open:rotate-90">
              ▸
            </span>
          </summary>
          {rows}
        </details>
      ) : (
        rows
      )}
      {stages.portfolioHref ? (
        <a href={stages.portfolioHref} className={`${LINK} min-h-11 self-start text-sm font-medium`}>
          Full translational profile (first or senior author, every publication type)
        </a>
      ) : null}
    </section>
  );
}

/** The panel for one stage count, or one reason articles are unstaged. */
function stageSpec(stages: BibliometricsStages, k: StageKey, papers: BibliometricsStages["papers"]["none"]): PanelSpec {
  const reason = (UNSTAGED_REASONS as readonly string[]).includes(k) ? (k as UnstagedReason) : null;
  const stage = reason ? "" : `${k.replace("-", "\u2013")} ${TRANSLATIONAL_STAGE_LABELS[k as (typeof TRANSLATIONAL_STAGES)[number]]}`;
  return {
    kind: "articles",
    key: `stage:${k}`,
    title: reason
      ? plural(papers.length, UNSTAGED_PANEL[reason][0], UNSTAGED_PANEL[reason][1])
      : `${plural(papers.length, "article", "articles")} staged ${stage}`,
    note: reason
      ? `Research articles in scope with no stage: ${UNSTAGED_LABEL[reason]}.`
      : `Research articles in scope, published since ${STAGE_FIRST_YEAR}, that ReCiterAI staged ${stage}.`,
    papers,
    link: stages.portfolioHref ? { href: stages.portfolioHref, label: "Open the full translational profile" } : null,
  };
}

/** "2019: 41 (first 6, senior 28, co-author 7)" */
const yearTip = (y: BibliometricsReport["output"]["byYear"][number]) =>
  `${y.year}: ${y.count}${y.count > 0 ? ` (first ${y.first}, senior ${y.senior}, co-author ${y.co})` : ""}`;

/** Papers shown before "Show all". */
const PAPERS_SHOWN = 5;
/** Bylines longer than this give the author total beside "co-author". */
const LARGE_BYLINE = 10;
/** The scholar's position, after the author list. */
const POSITION_TEXT: Record<BibliometricsPaper["position"], string> = {
  first: "first author",
  senior: "senior author",
  co: "co-author",
};
/** Cell padding: 20px top and bottom, 16px at the row's ends, 16px between
 *  columns; the header uses the same sides, so labels sit over their values. */
const CELL = "px-2 py-5 align-top first:pl-4 last:pr-4";
/** Sticky under the console bar (56px), and from md up under the tab's own bar too. */
const HEAD =
  "bg-apollo-surface-2 sticky top-14 z-10 px-2 py-2.5 text-left text-[13px] font-medium shadow-[0_1px_0_var(--color-apollo-border)] first:pl-4 last:pr-4 md:top-[calc(3.5rem+var(--bibliometrics-bar,0px))] print:static";
const TAG = "mr-1.5 inline-block rounded px-1.5 py-px align-[1px] text-[11px] font-semibold";

type RankBy = "nih" | "reach";
const RANK_BY: ReadonlyArray<[RankBy, string]> = [
  ["nih", "NIH percentile"],
  ["reach", "Furthest reach"],
];

/** "a, b, c, then d": report 27's type order in the Furthest reach lead. */
const thenList = (xs: readonly string[]) => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")}, then ${xs.at(-1)}`);

/** Most impactful papers: ranked by NIH percentile or by Furthest reach; five,
 *  then all ten. */
function PapersList({ report: r, reach }: { report: BibliometricsReport; reach: ScholarReach | null }) {
  const [rankBy, setRankBy] = React.useState<RankBy>("nih");
  const [showAll, setShowAll] = React.useState(false);
  const list = rankBy === "nih" ? r.papers.rows : r.papers.reach;
  const rows = showAll ? list : list.slice(0, PAPERS_SHOWN);
  const query = bibliometricsQuery(r.scholar.cwid, r.filters);
  return (
    <>
      <p className="text-apollo-ink-2" data-testid="bibliometrics-papers-lead">
        {rankBy === "nih"
          ? "Ranked by NIH percentile, then author position, citation ratio and citation count."
          : `Ranked by the furthest type of document that cites each paper (${thenList(r.reach.types.map((t) => t.noun[1]))}), then by citing documents and NIH percentile.`}
      </p>
      <div
        role="group"
        aria-label="Rank by"
        className="border-apollo-border-strong inline-flex self-start overflow-hidden rounded-lg border print:hidden"
        data-testid="bibliometrics-rank-by"
      >
        {RANK_BY.map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={rankBy === value}
            onClick={() => setRankBy(value)}
            className={`min-h-9 px-3 text-sm ${rankBy === value ? "bg-apollo-slate font-semibold text-white" : "bg-apollo-surface"}`}
          >
            {label}
          </button>
        ))}
      </div>
      {/* No overflow wrapper: it would stop the header sticking. Fixed
          layout keeps the numbers under their labels; phones drop the ratio. */}
      <div>
        <table className="w-full table-fixed text-sm tabular-nums">
          <thead>
            <tr className="text-apollo-ink-2">
              <th scope="col" className={HEAD}>
                Paper
              </th>
              <th scope="col" className={`${HEAD} w-[84px] text-right sm:w-[96px]`}>
                <MetricHead label="NIH pctl" term="NIH percentile" text={METRIC_HELP.percentile} />
              </th>
              <th scope="col" className={`${HEAD} w-[104px] text-right max-sm:hidden`}>
                <MetricHead label="Citation ratio" term="Citation ratio (relative citation ratio)" text={METRIC_HELP.citationRatio} />
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <PaperRow
                // Keyed by the ranking too: a paper in both lists starts closed in each.
                key={`${rankBy}:${p.pmid}`}
                paper={p}
                report={r}
                reach={reach}
                endpoint={`${PATH}?${query}&${new URLSearchParams({ part: "paper-docs", pmid: p.pmid })}`}
                tagged={rankBy === "reach"}
                early={isEarlyPercentile(p, r.asOf)}
              />
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-apollo-ink-2 text-[13px]">
          Showing {rows.length} of the top {list.length} · {r.papers.matching.toLocaleString()}{" "}
          {r.papers.matching === 1 ? "article" : "articles"} in scope
        </span>
        {list.length > PAPERS_SHOWN ? (
          <button
            type="button"
            onClick={() => setShowAll((v) => !v)}
            className="border-apollo-border-strong bg-apollo-surface min-h-10 rounded-lg border px-3.5 text-sm font-medium"
          >
            {showAll ? `Show top ${PAPERS_SHOWN}` : `Show all ${list.length}`}
          </button>
        ) : null}
      </div>
    </>
  );
}

/** "6 guidelines, 2 consensus statements, 1 health authority report": what a
 *  guidelines-or-policy chip merges. */
function policySplit(p: BibliometricsPaper): string {
  return (
    [
      [p.guidelines, "guideline", "guidelines"],
      [p.consensus, "consensus statement", "consensus statements"],
      [p.authorities, "health authority report", "health authority reports"],
    ] as const
  )
    .filter(([n]) => n > 0)
    .map(([n, one, many]) => plural(n, one, many))
    .join(", ");
}

/** The tag under Furthest reach: the paper's furthest citing type. */
function FurthestTag({ paper: p, report: r }: { paper: BibliometricsPaper; report: BibliometricsReport }) {
  if (!p.furthest) return null;
  const reviews = p.furthest === "review";
  return (
    <span
      className={`${TAG} ${reviews ? "bg-apollo-surface-2 text-apollo-ink" : "bg-apollo-slate text-white"}`}
      data-testid={`bibliometrics-furthest-${p.pmid}`}
    >
      {reviews ? "systematic reviews only" : r.reach.types.find((t) => t.type === p.furthest)!.noun[1]}
    </span>
  );
}

function PaperRow({
  paper: p,
  report: r,
  reach,
  endpoint,
  tagged,
  early,
}: {
  paper: BibliometricsPaper;
  report: BibliometricsReport;
  reach: ScholarReach | null;
  /** This tab's `part=paper-docs` request for the paper. */
  endpoint: string;
  /** Furthest reach: the first line starts with the paper's furthest type. */
  tagged: boolean;
  /** The percentile is an early figure (this year or last). */
  early: boolean;
}) {
  const id = citationIdentifier(p.pmid);
  const coId = `bibliometrics-coauthors-${p.pmid}`;
  const [coOpen, setCoOpen] = React.useState(false);
  // The scholar's own name would repeat on every row and say nothing.
  const coauthors = p.wcmAuthors.filter((a) => a.cwid !== r.scholar.cwid);
  // One chip per citing type with a count, in report 27's order; each lists
  // the paper's documents of that type inside the row.
  const chips: RowChip[] = r.reach.types.flatMap((t) => {
    const n = p.reach[t.type];
    if (n === 0) return [];
    const href = reach?.lines.find((l) => l.type === t.type)?.href;
    return [
      {
        type: t.type,
        label: `${t.noun[1]} ${n.toLocaleString()}`,
        title: t.type === "policy" ? policySplit(p) : undefined,
        docsHref: href ? `${href}&${new URLSearchParams({ view: "documents", pmid: p.pmid })}` : undefined,
      },
    ];
  });
  const coToggle =
    coauthors.length > 0 ? (
      <button
        type="button"
        aria-expanded={coOpen}
        aria-controls={coId}
        onClick={() => setCoOpen((v) => !v)}
        className={`${LINK} min-h-[26px] rounded px-1 text-xs`}
        data-testid={`bibliometrics-coauthors-toggle-${p.pmid}`}
      >
        {plural(coauthors.length, "WCM co-author", "WCM co-authors")}
      </button>
    ) : null;
  return (
    <tr className="border-apollo-border border-b" data-testid={`bibliometrics-paper-${p.pmid}`}>
      <td className={CELL}>
        {tagged ? <FurthestTag paper={p} report={r} /> : null}
        <PaperTitle pmid={p.pmid} title={p.title} className="font-medium" />
        <div className="text-apollo-ink-2 mt-1 text-[13px] leading-normal" data-testid={`bibliometrics-authors-${p.pmid}`}>
          {p.authors.map((a, i) => (
            <React.Fragment key={i}>
              {i > 0 ? ", " : ""}
              {a.bold ? <strong className="text-apollo-ink font-semibold">{a.name}</strong> : a.name}
            </React.Fragment>
          ))}
          {p.etAl ? ", et al." : ""}
          {p.scholarAuthor ? (
            <>
              , <strong className="text-apollo-ink font-semibold">{p.scholarAuthor}</strong>
            </>
          ) : null}
          {p.authors.length > 0 ? " · " : ""}
          <span className="text-apollo-ink">
            {POSITION_TEXT[p.position]}
            {/* On a consortium paper "co-author" means one of hundreds: say so. */}
            {p.position === "co" && p.authorCount > LARGE_BYLINE ? `, one of ${p.authorCount.toLocaleString()} authors` : ""}
          </span>
        </div>
        <div className="text-apollo-ink-2 mt-0.5 text-[13px] leading-normal" data-testid={`bibliometrics-ref-${p.pmid}`}>
          {p.journal ? <PubJournal value={p.journal} /> : null}
          {p.journal && p.dated ? ". " : ""}
          {p.dated ? `${p.dated}.` : ""}
          {p.journal || p.dated ? " · " : ""}
          {id.label === "PMID" ? (
            <a href={`https://pubmed.ncbi.nlm.nih.gov/${p.pmid}/`} target="_blank" rel="noopener noreferrer" className={LINK}>
              PMID {id.value}
            </a>
          ) : (
            <span>
              {id.label} {id.value}
            </span>
          )}
          {p.doi ? (
            <>
              {" · "}
              <a href={`https://doi.org/${p.doi}`} target="_blank" rel="noopener noreferrer" className={LINK} title={p.doi}>
                DOI
              </a>
            </>
          ) : null}
          {" · "}
          {plural(p.citationCount, "citation", "citations")} (Scopus)
        </div>
        <div data-testid={`bibliometrics-signals-${p.pmid}`}>
          <RowCitations
            chips={chips}
            hot={null}
            total={0}
            endpoint={endpoint}
            notable={null}
            trailing={
              chips.length > 0 ? (
                coToggle
              ) : (
                <>
                  <span className="text-apollo-ink-2 py-0.5 text-xs leading-[22px]">
                    Not cited downstream yet{coToggle ? " ·" : ""}
                  </span>
                  {coToggle}
                </>
              )
            }
          />
        </div>
        {coOpen ? <CoAuthors id={coId} authors={coauthors} /> : null}
      </td>
      <td className={`${CELL} text-right text-[15px] font-medium`}>
        {percentileText(p)}
        {early ? <div className="text-apollo-ink-2 text-xs font-normal">early</div> : null}
      </td>
      <td className={`${CELL} text-right text-[15px] max-sm:hidden`}>{p.relativeCitationRatio?.toFixed(1) ?? "n/a"}</td>
    </tr>
  );
}

/** A metric column's label: a dotted-underlined button whose definition shows
 *  on hover and on keyboard focus. */
function MetricHead({
  label,
  term,
  text,
  align = "end",
}: {
  label: string;
  /** The tooltip's heading; none when the label already names the figure. */
  term?: string;
  text: string;
  align?: "start" | "end";
}) {
  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            className={`hover:text-apollo-slate cursor-help underline decoration-dotted underline-offset-[3px] ${
              align === "end" ? "text-right" : "text-left"
            }`}
          >
            {label}
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom" align={align} className="max-w-[280px] text-left text-[12.5px] leading-[1.45]">
          {term ? <span className="block font-semibold">{term}</span> : null}
          {text}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/** A citing type's name in the Downstream reach table: its definition (report
 *  27's `REACH_TYPE_DEFINITION`) shows on hover and on keyboard focus. */
function TypeTerm({ label, text, testId }: { label: string; text: string; testId: string }) {
  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            className="hover:text-apollo-slate cursor-help text-left underline decoration-dotted underline-offset-[3px]"
            data-testid={testId}
          >
            {label}
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom" align="start" className="max-w-[300px] text-left text-[12.5px] leading-[1.45]">
          <span className="block font-semibold">{label}</span>
          {text}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/** The WCM co-authors, opened from the paper's "N WCM co-authors" toggle. */
function CoAuthors({ id, authors }: { id: string; authors: BibliometricsPaper["wcmAuthors"] }) {
  return (
    <div id={id} className="text-apollo-ink-2 mt-1 text-[13px]">
      WCM co-authors:{" "}
      <span className="text-apollo-ink">
        {authors.map((a, i) => (
          <React.Fragment key={a.cwid}>
            {i > 0 ? ", " : ""}
            <ScholarHoverCard cwid={a.cwid}>
              <span>{a.name}</span>
            </ScholarHoverCard>
          </React.Fragment>
        ))}
      </span>
    </div>
  );
}

/** A reach group's colour, report 27's: the first group navy, reviews-only
 *  gray, not cited the empty track. */
const GROUP_FILL: Record<ReachGroup, string> = {
  reach: "bg-apollo-slate",
  reviews: "bg-muted-foreground/45",
  none: "bg-apollo-surface-2 border border-apollo-border",
};
const GROUPS: readonly ReachGroup[] = ["reach", "reviews", "none"];
const BIG = "text-[36px] leading-none font-semibold tracking-[-0.02em] tabular-nums";

function Swatch({ g }: { g: ReachGroup }) {
  return <span aria-hidden className={`inline-block size-[11px] shrink-0 rounded-[3px] ${GROUP_FILL[g]}`} />;
}

/** How far the articles in scope travel beyond journal citations, counted as
 *  report 27 counts them: its headline, reach bar, legend and years, then one
 *  table in its type order. Every count opens its list in the panel. */
function DownstreamReach({ report: r, reach }: { report: BibliometricsReport; reach: ScholarReach | null }) {
  const { groups, scope, share, phrase } = r.reach;
  const group = (g: ReachGroup, n: number, testId: string, papers?: ReturnType<typeof papersFor>, from = "reach") => (
    <PanelCount
      n={n}
      spec={articlesSpec(r, REACH_GROUP_LIST[g], from, papers ? { papers } : {})}
      testId={testId}
      className="font-semibold"
    />
  );
  const definition = (t: ReachType) => r.reach.types.find((x) => x.type === t)!.definition;
  /** A Citing documents count, its documents asked for when the panel opens. */
  const docs = (lv: CitingLevel, n: number) => (
    <PanelCount
      n={n}
      spec={{
        kind: "docs",
        key: `docs:${lv}`,
        title: plural(n, DOC_NOUN[lv][0], DOC_NOUN[lv][1]),
        note: citingDocsNote(lv),
        level: lv,
        n,
        link: reachLinkOf(reach, lv, "documents"),
      }}
      testId={`bibliometrics-docs-count-${lv}`}
      className="min-h-6 font-medium"
    />
  );
  const inventions = r.patents.inventions;
  const patentsCount = (
    // The inventions open in the panel, with the Excel download and report 25 in its footer.
    <PanelCount
      n={inventions}
      unit={inventions === 1 ? "invention" : "inventions"}
      spec={{
        kind: "inventions",
        key: "patents",
        title: plural(inventions, "invention (patent family)", "inventions (patent families)"),
        note:
          "Inventions citing the research articles in scope, newest first; related patents of one invention are grouped." +
          (r.patents.list.length < inventions
            ? ` Listing the newest ${r.patents.list.length.toLocaleString("en-US")}; the download lists them all.`
            : ""),
        inventions: r.patents.list,
        n: inventions,
        download: `${PATENTS_DOWNLOAD_PATH}?cwid=${encodeURIComponent(r.scholar.cwid)}`,
        reportHref: r.patents.reportHref,
      }}
      testId="bibliometrics-patents-count"
      className="min-h-6 font-medium"
    />
  );
  const yearPapers = (key: CountKey, year: number) => papersFor(r, key).filter((p) => p.year === year);
  return (
    <section className={SECTION} data-testid="bibliometrics-impact">
      <SectionHead title="Downstream reach" />
      <p className="text-apollo-ink-2">
        How far the articles in scope travel beyond journal citations, counted the same way as the Downstream reach report.
      </p>
      {/* The headline: report 27's first reach group's share, and what it is of. */}
      <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1" data-testid="bibliometrics-reach-headline">
        <span className={BIG}>
          <PanelCount
            n={groups.reach}
            display={share}
            label={`${share}: ${plural(groups.reach, "article", "articles")} cited by ${phrase}`}
            spec={articlesSpec(r, "reach", "headline")}
            testId="bibliometrics-reach-share"
            className="font-semibold"
          />
        </span>
        <span className="text-[15px]">
          of <PanelCount n={scope} spec={articlesSpec(r, "all", "headline")} testId="bibliometrics-reach-scope" />{" "}
          {scope === 1 ? "article was" : "articles were"} cited by {phrase}
        </span>
      </div>
      {/* The reach bar: every article in scope, in its one group; not cited is the empty track. */}
      <div
        role="img"
        aria-label={GROUPS.map((g) => `${r.reach.groupShort[g]}: ${groups[g].toLocaleString()}`).join(", ")}
        className="bg-apollo-surface-2 flex h-3.5 gap-0.5 overflow-hidden rounded"
        data-testid="bibliometrics-reach-bar"
      >
        {(["reach", "reviews"] as const).map((g) =>
          groups[g] > 0 ? (
            <span
              key={g}
              data-group={g}
              className={`block h-full ${GROUP_FILL[g]}`}
              style={{ width: `${(groups[g] / Math.max(1, scope)) * 100}%` }}
            />
          ) : null,
        )}
      </div>
      <div className="text-apollo-ink-2 flex flex-wrap gap-x-5 gap-y-1.5 text-[13px]" data-testid="bibliometrics-reach-legend">
        {GROUPS.map((g) => (
          <span key={g} className="inline-flex items-center gap-1.5">
            <Swatch g={g} />
            {r.reach.groupShort[g]} {group(g, groups[g], `bibliometrics-reach-legend-${g}`)}
          </span>
        ))}
      </div>
      {r.reach.byYear.length > 1 ? (
        <details className="text-apollo-ink-2 text-[13px]" data-testid="bibliometrics-reach-years">
          <summary className="w-fit min-h-6 cursor-pointer">By publication year</summary>
          <div className="mt-2.5 ml-1 grid grid-cols-[44px_minmax(0,260px)_auto] items-center gap-x-2.5 gap-y-1">
            {r.reach.byYear.map((y) => {
              const width = (n: number) => `${(n / Math.max(1, y.scope)) * 100}%`;
              const from = `year:${y.year}`;
              const titled = (key: CountKey, papers: ReturnType<typeof papersFor>) => {
                const { noun } = listPanel(r, key);
                return { papers, title: `${plural(papers.length, noun[0], noun[1])}, published ${y.year}` };
              };
              return (
                <React.Fragment key={y.year}>
                  <span className="text-apollo-ink font-medium">{y.year}</span>
                  <span className="bg-apollo-surface-2 flex h-2 overflow-hidden rounded-[3px]" aria-hidden>
                    <span className={`block h-full ${GROUP_FILL.reach}`} style={{ width: width(y.reach) }} />
                    <span className={`block h-full ${GROUP_FILL.reviews}`} style={{ width: width(y.reviews) }} />
                  </span>
                  <span className="tabular-nums" data-testid={`bibliometrics-reach-year-${y.year}`}>
                    {y.share} (
                    <PanelCount
                      n={y.reach}
                      spec={articlesSpec(r, "reach", from, titled("reach", yearPapers("reach", y.year)))}
                      testId={`bibliometrics-reach-year-${y.year}-reach`}
                    />{" "}
                    of{" "}
                    <PanelCount
                      n={y.scope}
                      spec={articlesSpec(r, "all", from, titled("all", yearPapers("all", y.year)))}
                      testId={`bibliometrics-reach-year-${y.year}-scope`}
                    />
                    )
                    {y.reviews > 0 ? (
                      <>
                        {" · "}
                        <PanelCount
                          n={y.reviews}
                          spec={articlesSpec(r, "reviewsOnly", from, titled("reviewsOnly", yearPapers("reviewsOnly", y.year)))}
                          testId={`bibliometrics-reach-year-${y.year}-reviews`}
                        />{" "}
                        reviews only
                      </>
                    ) : null}
                  </span>
                </React.Fragment>
              );
            })}
          </div>
        </details>
      ) : null}
      {/* Fixed layout and fixed column widths: opening a count (which bolds
          it) never moves a column. */}
      <table className="mt-3 w-full table-fixed text-sm tabular-nums" data-testid="bibliometrics-reach-table">
        <colgroup>
          <col />
          <col className="w-[84px] sm:w-[110px]" />
          <col className="w-[112px] sm:w-[150px]" />
        </colgroup>
        <thead>
          <tr className="bg-apollo-surface-2 text-apollo-ink-2 text-[13px]">
            <th scope="col" className="px-3 py-2 text-left font-medium">
              Cited by
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              Articles
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              Citing documents
            </th>
          </tr>
        </thead>
        <tbody>
          {reachTableRows(r).map((row) =>
            "separator" in row ? (
              <tr key="separator">
                <th
                  colSpan={3}
                  scope="colgroup"
                  className="text-apollo-ink-2 border-apollo-border border-b px-3 pt-5 pb-1.5 text-left text-xs font-semibold tracking-[0.05em] uppercase"
                >
                  {row.separator}
                </th>
              </tr>
            ) : (
              <tr key={row.key} className="border-apollo-border border-b" data-testid={`bibliometrics-reach-row-${row.key}`}>
                {/* Baseline, not top: a count button and a plain 0 sit on one
                    line across both columns and the label. */}
                <th
                  scope="row"
                  className={`py-2.5 pr-3 text-left align-baseline font-normal break-words ${
                    row.sub ? "text-apollo-ink-2 pl-8 text-[13px]" : "pl-3"
                  }`}
                >
                  {row.type ? (
                    <TypeTerm label={row.label} text={definition(row.type)} testId={`bibliometrics-type-${row.type}`} />
                  ) : (
                    row.label
                  )}
                  {row.note ? <span className="text-apollo-ink-2"> ({row.note})</span> : null}
                </th>
                <td className="px-3 py-2.5 text-right align-baseline">
                  <PanelCount
                    n={row.papers}
                    spec={articlesSpec(r, row.key, "cited", { citedBy: row.key, link: reachLinkOf(reach, row.key) })}
                    testId={`bibliometrics-cited-${row.key}`}
                    className="min-h-6 font-medium"
                  />
                </td>
                <td className="px-3 py-2.5 text-right align-baseline">
                  {row.level === null ? patentsCount : docs(row.level, row.documents)}
                </td>
              </tr>
            ),
          )}
        </tbody>
      </table>
      {reach?.shared ? <SharedReachBox shared={reach.shared} scholar={r.scholar.name} /> : null}
    </section>
  );
}

/** How many of the box's rows show: the rest are in the panel. */
const SHARED_BOX_ROWS = 3;

/**
 * "Shared reach at WCM" (report 27's G3, scoped to this scholar): colleagues
 * who have never co-authored with this scholar whose papers are cited by the
 * same documents. A different kind of reach from the table above (colleagues,
 * not documents), so its own box. The colleague count and "See all" open every
 * row in the panel; the top rows show here, each opening its documents in
 * place. The report link opens report 27's Shared reach tab on the same list.
 */
function SharedReachBox({ shared: s, scholar }: { shared: NonNullable<ScholarReach["shared"]>; scholar: string }) {
  const n = s.rows.length;
  const spec: PanelSpec = {
    kind: "shared",
    key: "shared",
    title: plural(n, "colleague with shared reach", "colleagues with shared reach"),
    note: s.definition,
    rows: s.rows,
    scholar,
    link: { href: s.href, label: "Open in the Downstream reach report" },
  };
  const reportLink = (
    <a href={s.href} className="text-apollo-slate font-medium hover:underline" data-testid="bibliometrics-shared-report">
      Open in the Downstream reach report
    </a>
  );
  return (
    <div className="border-apollo-border mt-4 overflow-hidden rounded-xl border" data-testid="bibliometrics-shared">
      <div className="flex items-start justify-between gap-4 px-4 pt-3.5 pb-2.5">
        <div className="min-w-0">
          <h4 className="m-0 text-[15px] font-semibold">Shared reach at WCM</h4>
          <p className="text-apollo-ink-2 mt-0.5 max-w-[60ch] text-[12.5px]" data-testid="bibliometrics-shared-definition">
            {s.definition}
          </p>
        </div>
        {n > 0 ? (
          <span className="mt-0.5 text-sm whitespace-nowrap">
            <PanelCount
              n={n}
              unit={n === 1 ? "colleague" : "colleagues"}
              spec={spec}
              testId="bibliometrics-shared-count"
            />
          </span>
        ) : null}
      </div>
      {n === 0 ? (
        <p
          className="border-apollo-border text-apollo-ink-2 flex flex-wrap items-baseline justify-between gap-2.5 border-t px-4 py-3 text-[13px]"
          data-testid="bibliometrics-shared-empty"
        >
          <span>
            {s.tooWide
              ? "Too many papers are in scope to find shared reach here."
              : `No colleagues share reach with this scholar at this threshold.`}
          </span>
          {reportLink}
        </p>
      ) : (
        <>
          <div className="border-apollo-border border-t" data-testid="bibliometrics-shared-rows">
            {s.rows.slice(0, SHARED_BOX_ROWS).map((row) => (
              <SharedRow key={row.cwid} row={row} scholar={scholar} testId="bibliometrics-shared-row" />
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-3 text-[13px]">
            <PanelCount
              n={n}
              display={`See all ${n.toLocaleString("en-US")} ${n === 1 ? "colleague" : "colleagues"}`}
              spec={spec}
              testId="bibliometrics-shared-see-all"
            />
            {reportLink}
          </div>
        </>
      )}
    </div>
  );
}
