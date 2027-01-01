/**
 * Report 26 — "Translational portfolio" body. Mockup: the Design canvas
 * "Translational portfolio: sidebar layout" (Main artboard; sample data only).
 * Grants and clinical trials are counted beside publications (tiles, the unit
 * table, the scholar rows, their own lists; rules in
 * `lib/edit/translational-portfolio-activities.ts`). Trials carry a stage from
 * their trial phase and grants one from ReciterAI's reading of their abstract:
 * Stage mix (spec J4) puts the three series in one card, each with its year
 * rows under a "By year" toggle; "Stage shares for" (`act`) switches the table
 * between them. A series is never mixed into another's shares.
 *
 * Layout (revision spec J1, J2, 2026-11-29; report header standard,
 * 2026-12-02): the shared header carries a one-sentence definition, the
 * Download menu and every definition, once, in its About drawer (`about`); the
 * filter rail (`ReportLayout`; one GET `AutoSubmitForm`: the scholar lookup,
 * then report 27's People and Papers sections with report 9's facets, org
 * units several at a time); then the stage key pinned under the console bar
 * (the page's only stage control), the scope line (the filters in plain
 * words), the summary tiles, Stage mix (a stacked bar per activity of the STAGED shares,
 * Stage assigned beside it, each segment opening its list), the unit
 * table, and the Scholars / Publications list (each scholar linking to their
 * own page, `/edit/scholar/[cwid]/translational-portfolio`, for a viewer who
 * may open it).
 *
 * Shares are among publications with a stage (`stagedShares`), so falling
 * coverage does not read as a shift between stages; Stage assigned shows the
 * coverage itself. A picked stage filters the lists, moves to the left end of
 * every stacked bar (one combined label for an unbroken run), and fades the
 * other stages; it never changes a count.
 *
 * Stage colours: one hue, light (T0) to dark (T3–4), because the stages are
 * ordered — this report's own palette. The shared `StageBadge` stays neutral.
 *
 * Server-rendered: every selection is a link or a GET form, so it lives in the
 * URL and the back button works. Printing (the Download menu's PDF) hides the
 * rail and the controls; the scholar list is left out of a printout when it is
 * over the export cap, as the spreadsheet leaves it out.
 * Loaders and params: `lib/edit/translational-portfolio-report.ts`.
 */
import Link from "next/link";
import { Fragment } from "react";

import { AutoSubmitForm } from "@/components/edit/auto-submit-form";
import { CountPanelProvider, PanelCount, PaperTitle } from "@/components/edit/bibliometrics-count-panel";
import { FiltersSheet } from "@/components/edit/filters-sheet";
import { ArticleCitationList } from "@/components/edit/reports/article-citation-list";
import { toCitationRow } from "@/components/edit/reports/article-count-body";
import { SELECT } from "@/components/edit/reports/citation-report-parts";
import { CopyPmid } from "@/components/edit/reports/policy-citations-client";
import { RailToggleSection } from "@/components/edit/reports/downstream-reach-rail-client";
import { personFacetOptions, summarize } from "@/components/edit/reports/person-facets";
import { RailChecklist } from "@/components/edit/reports/rail-checklist";
import { AboutEntries, FilterChips, RAIL_GROUP_BODY, RailSection, ReportCard, ReportLayout, ReportRail } from "@/components/edit/reports/report-ui";
import { KeepScroll, PortfolioDownloadMenu, RowWorks, RowWorksPanel, RowWorksToggle, ScholarLookup, ScrollToHash, YearRowsToggle } from "@/components/edit/reports/translational-portfolio-client";
import {
  STAGE_FILL,
  stageMark,
  stageTagEdge,
  StageDefinitions,
  StageKey,
  StageSwatch,
  PaperAreas,
  StageTag,
  SubstageTags,
  selectionLabel,
  stageName,
  t0PartMark,
  TipBody,
} from "@/components/edit/reports/translational-portfolio-parts";
import { PublicationModalProvider } from "@/components/publication/publication-modal";
import { HeadshotAvatar } from "@/components/scholar/headshot-avatar";
import { Button } from "@/components/ui/button";
import { HoverTooltip } from "@/components/ui/hover-tooltip";
import { SCHOLAR_EXPORT_CAP } from "@/lib/api/export-scholars";
import { loadArticleList } from "@/lib/edit/article-count-report";
import { loadBibliometricsAccess } from "@/lib/edit/bibliometrics-access";
import { loadPortfolioReachTile } from "@/lib/edit/downstream-reach-entry";
import { REACH_TYPES, reachPhrase } from "@/lib/edit/downstream-reach-report";
import { isDefaultPersonTypes, PERSON_TYPE_SENT } from "@/lib/edit/person-filter";
import type { AdminReportProps, ReportRender } from "@/components/edit/reports/report-registry";
import {
  canSeeT0Substage,
  T0_SUBSTAGE_DEFINITIONS,
  T0_SUBSTAGE_INTERNAL_NOTE,
  T0_SUBSTAGE_LABELS,
  T0_SUBSTAGE_LIMIT,
  T0_SUBSTAGES,
  THERAPY_DEFINITION,
  THERAPY_LABEL,
  THERAPY_PARAM,
  type T0PartCounts,
  type T0Substage,
} from "@/lib/edit/t0-substage";
import {
  activityListScope,
  COUNTING_RULE,
  countsIn,
  countsTotal,
  defaultYears,
  exactStagedShares,
  GAP_SHARE,
  loadPaperAreas,
  loadPortfolio,
  loadPortfolioChoices,
  MIN_AREA_SIZE,
  SMALL_UNIT_STAGED,
  type TableSort,
  MIN_SCHOLAR_ACTIVITIES,
  parsePortfolioReportParams,
  PORTFOLIO_PAGE_SIZE,
  portfolioQueryString,
  portfolioScopeItems,
  defaultUnitTab,
  disabledUnitTabs,
  MIN_STABLE_STAGED,
  stageAssignedShare,
  stagedShares,
  stagedTotal,
  STAGE_ACTIVITIES,
  STAGE_ACTIVITY_LABELS,
  stagesLabel,
  TABLE_PREVIEW_ROWS,
  UNIT_TABS,
  mixTrend,
  type PortfolioData,
  type PortfolioItemKind,
  type PortfolioParams,
  type RecentWork,
  type StageCounts,
  type T0Pair,
  type T0Split,
  type UnitTab,
} from "@/lib/edit/translational-portfolio-report";
import { scholarPortfolioHref } from "@/lib/edit/translational-portfolio-scholar";
import {
  ACTIVITY_AREA_RULE,
  GRANT_RULE,
  PHASE_OF_STAGE,
  TRIAL_RULE,
  type PortfolioGrant,
  type PortfolioTrial,
} from "@/lib/edit/translational-portfolio-activities";
import { institutionDisplayName } from "@/lib/institutions";
import { methodologyHref } from "@/lib/methodology-anchors";
import {
  GRANT_STAGE_RULE,
  isAdjacentRun,
  NO_STAGE_DEFINITION,
  NO_STAGE_LABEL,
  stageDefinition,
  TRIAL_STAGE_RULE,
  TRANSLATIONAL_STAGE_LABELS,
  TRANSLATIONAL_STAGES,
  type TranslationalStage,
} from "@/lib/translational-stage";
import { cn } from "@/lib/utils";

const H2 = "text-xl font-semibold";
/** The side panel's lists (`app/api/edit/reports/translational-portfolio/items`). */
const ITEMS_PATH = "/api/edit/reports/translational-portfolio/items";
const EYEBROW = "text-muted-foreground text-xs font-medium tracking-[0.05em] uppercase";
const LINK = "text-apollo-slate hover:underline";
/** The coverage (Stage assigned) bar: greige, never a stage colour. */
const COVERAGE = "#8a8178";

// The palette and the stage tag live with the stage key; re-exported for the scholar page and report 27.
export { STAGE_FILL, StageTag };

const code = (s: TranslationalStage) => s.replace("-", "–");
const pct = (n: number) => `${Math.round(n)}%`;
/** A rule without its leading "Grants: " label, for a list that already names it. */
const unlabelled = (rule: string) => ((t) => t.charAt(0).toUpperCase() + t.slice(1))(rule.slice(rule.indexOf(": ") + 2));

function toSearchParams(sp: AdminReportProps["searchParams"]): URLSearchParams {
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    for (const x of Array.isArray(v) ? v : v === undefined ? [] : [v]) out.append(k, x);
  }
  return out;
}

/** A stage code with its definition on hover and keyboard focus. */
export function StageTerm({ k, children }: { k: TranslationalStage | "none"; children: React.ReactNode }) {
  const text = k === "none" ? NO_STAGE_DEFINITION : `${TRANSLATIONAL_STAGE_LABELS[k]}: ${stageDefinition(k)}`;
  return (
    <HoverTooltip text={text} wide>
      <span tabIndex={0} className="cursor-help underline decoration-dotted underline-offset-[3px]">
        {children}
      </span>
    </HoverTooltip>
  );
}

function Segmented({
  label,
  items,
}: {
  label: string;
  items: { key: string; label: string; href: string; on: boolean; disabled?: string }[];
}) {
  return (
    <nav aria-label={label} className="bg-apollo-surface-2 border-apollo-border-strong flex flex-wrap gap-0.5 rounded-[10px] border p-[3px] print:hidden">
      {items.map((t) =>
        t.disabled ? (
          <span
            key={t.key}
            role="link"
            aria-disabled="true"
            title={t.disabled}
            className="text-muted-foreground flex min-h-9 cursor-not-allowed items-center rounded-[7px] px-3 text-[13px] opacity-60"
          >
            {t.label}
            <span className="sr-only">. {t.disabled}.</span>
          </span>
        ) : (
        <Link
          key={t.key}
          href={t.href}
          aria-current={t.on ? "page" : undefined}
          className={cn(
            "flex min-h-9 items-center rounded-[7px] px-3 text-[13px]",
            t.on ? "bg-apollo-surface text-foreground font-medium shadow-sm" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {t.label}
        </Link>
        ),
      )}
    </nav>
  );
}

function Tile({ label, value, sub }: { label: string; value: React.ReactNode; sub: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col">
      <span className="text-[30px] leading-[1.2] font-semibold tracking-[-0.025em] tabular-nums">{value}</span>
      <span className="font-medium">{label}</span>
      <span className="text-muted-foreground text-[13px]">{sub}</span>
    </div>
  );
}

/** A thin bar for a share (0–100), optionally with a tick at another share. */
function ThinBar({ share, color, tick }: { share: number; color: string; tick?: number }) {
  return (
    <span className="bg-apollo-surface-2 relative mt-1 block h-1 rounded-sm" aria-hidden>
      <span className="block h-1 rounded-sm" style={{ width: `${Math.min(100, share)}%`, background: color }} />
      {tick !== undefined && (
        <span className="absolute -top-1 -ml-px h-3 w-0.5 rounded-[1px] bg-[#2a2421]" style={{ left: `${Math.min(100, tick)}%` }} />
      )}
    </span>
  );
}

/**
 * The staged shares of one row as a stacked bar (spec J2). With no stage
 * picked: stage order, labels on segments of 7% or more. With a pick: the
 * picked stages move to the left end in stage order, so every bar's pick shares
 * a baseline, and the others take the unselected mark (`stageMark`: a neutral
 * fill, the stage's colour along its foot; never opacity). A pick that is one
 * unbroken run (T0 + T1) gets one combined label ("T0 + T1 38%"; the number
 * alone when `named` is off); a pick that skips a stage gets none, since its
 * sum describes no part of the spectrum. The label is inside the pick where it
 * fits; where it does not, it is a white flag on the pick's end, edged in the
 * pick's colour. With `pickLabel` off (Stage mix, whose own column carries the
 * combined share) nothing sits over the bar: each picked segment keeps its own.
 *
 * With `t0` (the T0 split, staff only): the T0 segment keeps its place, colour
 * and total width and is drawn in two parts, Mechanism and discovery (with the
 * T0 items that have no label) then Animal models, hatched (`t0PartMark`).
 */
function MixBar({
  counts,
  picked,
  height = 28,
  labels = true,
  named = true,
  pickLabel = true,
  minLabel = 7,
  notch,
  segment,
  t0,
}: {
  counts: StageCounts;
  /** T0 by part: draws the T0 segment in two parts. */
  t0?: T0PartCounts;
  picked: readonly TranslationalStage[];
  height?: number;
  labels?: boolean;
  named?: boolean;
  /** The combined label over a picked run. */
  pickLabel?: boolean;
  /** The smallest segment (in %) that carries its share as a label. */
  minLabel?: number;
  /** A reference's combined share of the picked run: marks at the bar's top and bottom edges (spec J6). */
  notch?: number;
  /** Draws a segment as a control (a tooltip and a side-panel button), given
   *  its width and its fill; the bar is then no longer hidden from readers.
   *  `part`: the segment is that part of T0, its width a share of T0's own. */
  segment?: (k: TranslationalStage, width: string, fill: React.ReactNode, part?: T0Substage) => React.ReactNode;
}) {
  const ex = exactStagedShares(counts);
  const shown = stagedShares(counts);
  const pick = TRANSLATIONAL_STAGES.filter((k) => picked.includes(k));
  const order = [...pick, ...TRANSLATIONAL_STAGES.filter((k) => !pick.includes(k))];
  const run = pick.length > 0 && isAdjacentRun(pick, TRANSLATIONAL_STAGES);
  const exSum = pick.reduce((n, k) => n + ex[k], 0);
  // The exact sum, rounded once, as the page's other combined figures are.
  const sum = Math.round(exSum);
  const text = `${named && pick.length > 1 ? `${selectionLabel(pick)} ` : ""}${sum}%`;
  const last = pick[pick.length - 1];
  // The label sits inside the pick when the end of it in one ink is wide
  // enough for the text; else it is a flag on the pick's end.
  let room = 0;
  for (let i = pick.length - 1; i >= 0 && STAGE_FILL[pick[i]].ink === STAGE_FILL[last].ink; i--) room += ex[pick[i]];
  const inside = room >= (named && pick.length > 1 ? 30 : 14);
  return (
    <span className="relative flex gap-0.5 overflow-hidden rounded bg-white" style={{ height }} aria-hidden={segment ? undefined : true} data-testid="mix-bar">
      {order
        .filter((k) => ex[k] > 0)
        .map((k) => {
          const faded = pick.length > 0 && !pick.includes(k);
          if (k === "T0" && t0) {
            const animal = Math.min(t0.animal, counts.T0);
            // The parts' labels add up to T0's own.
            const animalPct = Math.min(shown.T0, Math.round((ex.T0 * animal) / counts.T0));
            const parts = (
              [
                ["mech", counts.T0 - animal, shown.T0 - animalPct],
                ["animal", animal, animalPct],
              ] as const
            ).filter(([, n]) => n > 0);
            return (
              <span key={k} className="flex" style={{ width: `${ex[k]}%` }} data-stage={k}>
                {parts.map(([part, n, label], i) => {
                  const width = `${(n / counts.T0) * 100}%`;
                  const partFill = (
                    <>
                      <span className="absolute inset-0" style={{ ...t0PartMark(part, faded), ...(i > 0 ? { borderLeft: "1px solid #fff" } : {}) }} />
                      {labels && !(run && pickLabel) && !faded && (ex.T0 * n) / counts.T0 >= minLabel ? <span className="relative">{label}%</span> : null}
                    </>
                  );
                  return segment ? (
                    <Fragment key={part}>{segment(k, width, partFill, part)}</Fragment>
                  ) : (
                    <span key={part} className="relative flex items-center justify-center text-xs font-medium tabular-nums" style={{ width, color: STAGE_FILL[k].ink }} data-part={part}>
                      {partFill}
                    </span>
                  );
                })}
              </span>
            );
          }
          const fill = (
            <>
              <span className="absolute inset-0" style={stageMark(k, faded)} />
              {labels && !(run && pickLabel) && !faded && ex[k] >= minLabel ? <span className="relative">{shown[k]}%</span> : null}
            </>
          );
          return segment ? (
            <Fragment key={k}>{segment(k, `${ex[k]}%`, fill)}</Fragment>
          ) : (
            <span
              key={k}
              className="relative flex items-center justify-center text-xs font-medium tabular-nums"
              style={{ width: `${ex[k]}%`, color: STAGE_FILL[k].ink }}
              data-stage={k}
            >
              {fill}
            </span>
          );
        })}
      {notch !== undefined && run && (
        <span aria-hidden className="pointer-events-none absolute inset-y-0" style={{ left: `calc(${Math.min(100, notch)}% - 1px)` }} data-testid="mix-bar-notch">
          <span className="absolute top-0 block h-1.5 w-0.5 bg-[#2a2421]" />
          <span className="absolute bottom-0 block h-1.5 w-0.5 bg-[#2a2421]" />
        </span>
      )}
      {labels && pickLabel && run && (
        <span
          className={cn(
            "pointer-events-none absolute top-1/2 -translate-y-1/2 text-[11.5px] leading-4 font-bold whitespace-nowrap tabular-nums",
            // Inside, the label's own ground hides the notch where the two meet.
            inside ? "rounded-sm px-0.5" : "rounded-r-sm bg-white px-1 shadow-sm",
          )}
          style={
            inside
              ? { right: `calc(${100 - exSum}% + 6px)`, color: STAGE_FILL[last].ink, background: STAGE_FILL[last].bg }
              : exSum > 70
                ? // No room after the pick: the flag sits on the pick's own end, not cut off by the bar.
                  { right: `${100 - exSum}%`, color: "#1f1f1d", borderLeft: `3px solid ${STAGE_FILL[last].bg}` }
                : { left: `${exSum}%`, color: "#1f1f1d", borderLeft: `3px solid ${STAGE_FILL[last].bg}` }
          }
          data-testid="mix-bar-pick"
          data-inside={inside}
        >
          {text}
        </span>
      )}
    </span>
  );
}

export async function renderTranslationalPortfolioReport({
  session,
  searchParams,
  basePath,
}: AdminReportProps): Promise<ReportRender> {
  const sp = toSearchParams(searchParams);
  // One scholar is a page of its own now: the registry redirects `?cwid=` to
  // it before this body runs, so the report itself never scopes to a scholar.
  const p = parsePortfolioReportParams(sp);
  const choices = await loadPortfolioChoices({ types: p.types, unitValues: p.units, insts: p.insts });
  // T0 in two parts and "Tests a therapy": WCM sign-ins only, while the flag is on.
  const split = canSeeT0Substage(session);
  const [data, reach] = await Promise.all([
    split ? loadPortfolio(p, choices, { split }) : loadPortfolio(p, choices),
    // A door into report 27, counted by that report: null unless it is on, the
    // viewer can open it, and it has a form for this page's filters. Its
    // failure leaves the page as it was.
    (split ? loadPortfolioReachTile(p, session, { byPart: true }) : loadPortfolioReachTile(p, session)).catch((err: unknown) => {
      console.error("[translational-portfolio] downstream reach tile failed", err);
      return null;
    }),
  ]);
  const articles =
    p.view === "activities" && data.activities.pmids.length > 0
      ? await (async () => {
          const { params, extra } = activityListScope(p, data.activities.pmids);
          const rows = await loadArticleList(params, { extra });
          const order = new Map(data.activities.pmids.map((id, i) => [id, i]));
          return rows.sort((a, b) => (order.get(a.pmid) ?? 0) - (order.get(b.pmid) ?? 0));
        })()
      : [];
  const articleAreas = await loadPaperAreas(articles.map((a) => a.pmid));

  const href = (q: Partial<PortfolioParams>, hash = "") => `${basePath}?${portfolioQueryString({ ...p, page: 1, ...q })}${hash}`;
  // A scholar's own page, under this page's filters; offered only for the
  // scholars this viewer may open it for (one batched check; the page re-checks).
  const personHref = (cwid: string) => scholarPortfolioHref(cwid, p);
  const canOpen = await loadBibliometricsAccess(data.scholars.rows.map((s) => s.cwid));
  const hasSel = p.stages.length > 0;
  /** Spec L's switch: a grant in scope has a stage. */
  const grantStaged = stagedTotal(data.grantStages.all) > 0;
  const total = countsTotal(data.all);
  const yearsLabel = p.from === p.to ? String(p.from) : `${p.from} to ${p.to}`;

  const unitName = p.units.map((u) => choices.labels.get(u) ?? u).join(", ");
  const areaLabel = new Map(choices.areas.map((a) => [a.id, a.label]));
  const instLabel = (c: string) => institutionDisplayName(c);
  const roleLabel = new Map(choices.facets.roleCategories.map((o) => [o.value, o.label]));
  const typeLabel = (t: string) => roleLabel.get(t) ?? t;
  const instSummary = p.insts.length === 0 ? "All institutions" : p.insts.length <= 2 ? p.insts.map(instLabel).join(", ") : `${p.insts.length} selected`;
  const defaults = defaultYears();

  // The scope line: the filters in plain words (they change in the rail).
  const isDefault =
    p.units.length === 0 && isDefaultPersonTypes(p.types, p.units) && p.insts.length === 0 && p.areas.length === 0 && p.from === defaults.from && p.to === defaults.to;
  // Never the bare URL: that is a first visit, which lands a unit
  // administrator on their own units (`portfolioLanding`). The defaults,
  // spelled out, are full-time faculty across all of WCM, so "Clear all" does not bounce back.
  const resetHref = `${basePath}?${portfolioQueryString(parsePortfolioReportParams(new URLSearchParams()))}`;
  const rangeSummary = p.from === p.to ? String(p.from) : `${p.from} to ${p.to}`;

  // The rail: report 27's panel (spec E4). The scholar lookup on top, then
  // People (report 9's facets) and Papers, each a toggled section.
  // Research areas: the ones in scope first, by volume, then the rest by name.
  const inScope = new Set(data.areaOrder);
  const areaOptions = [
    ...data.areaOrder.map((id) => ({ value: id, label: areaLabel.get(id) ?? id })),
    ...choices.areas.filter((a) => !inScope.has(a.id)).map((a) => ({ value: a.id, label: a.label })),
  ];
  const facetOpts = personFacetOptions(choices.facets, { types: p.types, units: p.units }, choices.labels, { typeLabel });
  const instOptions = facetOpts.institutions.map((o) => ({ ...o, value: o.value.replace(/^inst:/, "") }));
  for (const i of p.insts) if (!instOptions.some((o) => o.value === i)) instOptions.push({ value: i, label: instLabel(i), count: 0 });
  const unitNames = (prefixes: string[]) =>
    p.units.filter((u) => prefixes.some((x) => u.startsWith(x))).map((u) => choices.labels.get(u) ?? u);
  const years = Array.from({ length: 40 }, (_, i) => new Date().getUTCFullYear() - i);
  const peopleSummary =
    [unitName, p.types.length > 0 ? summarize(p.types.map(typeLabel)) : null, p.insts.length > 0 ? instSummary : null].filter(Boolean).join(" · ") ||
    "Everyone";
  const papersSummary = `${rangeSummary} · ${p.areas.length === 0 ? "all research areas" : summarize(p.areas.map((a) => areaLabel.get(a) ?? a))}`;
  const rail = (
    <ReportRail
      resetHref={isDefault ? null : resetHref}
      resetLabel="Clear all"
      help="Filters apply automatically."
      className="print:hidden"
      testId="portfolio-rail"
    >
      <AutoSubmitForm action={basePath} className="group" data-testid="portfolio-filters">
        {p.stages.map((s) => (
          <input key={s} type="hidden" name="stage" value={s} />
        ))}
        {p.by !== defaultUnitTab(p) && <input type="hidden" name="by" value={p.by} />}
        {p.view !== "scholars" && <input type="hidden" name="view" value={p.view} />}
        {p.act !== "pubs" && <input type="hidden" name="act" value={p.act} />}
        {p.allRows && <input type="hidden" name="rows" value="all" />}
        {p.sort !== "selected" && <input type="hidden" name="sort" value={p.sort} />}
        <div className="border-apollo-rail-border flex flex-col gap-2 border-t px-[18px] py-3" data-testid="portfolio-rail-scholar">
          <span className="text-muted-foreground text-xs font-semibold tracking-[0.08em] uppercase">Scholar</span>
          <span className="text-sm">Open one scholar&rsquo;s portfolio</span>
          <ScholarLookup report={portfolioQueryString({ ...p, cwid: null, q: "", page: 1 })} />
        </div>
        <RailToggleSection
          title="People"
          note="Counts beside options are active people."
          summary={peopleSummary}
          changed={p.units.length > 0 || !isDefaultPersonTypes(p.types, p.units) || p.insts.length > 0}
          testId="portfolio-section-people"
        >
          <div className={RAIL_GROUP_BODY}>
            <RailSection label="Person type" summary={p.types.length === 0 ? "Everyone" : summarize(p.types.map(typeLabel))} testId="portfolio-rail-type">
              {/* Says the group was submitted: no person type ticked then means
                  every type, not the full-time faculty default. */}
              <input type="hidden" name="type" value={PERSON_TYPE_SENT} />
              <RailChecklist name="type" roomy options={facetOpts.types} selected={p.types} searchPlaceholder="Search person types…" collapseAfter={6} countLabel="People" />
              <p className="text-muted-foreground text-xs">
                None checked = everyone.{p.units.length > 0 && " The All of WCM row counts the same types."}
              </p>
            </RailSection>
            <RailSection label="Department / division" summary={summarize(unitNames(["dept:", "div:"]))} testId="portfolio-rail-unit">
              <RailChecklist name="unit" roomy options={facetOpts.units} selected={p.units} searchPlaceholder="Search departments and divisions…" collapseAfter={8} countLabel="People" />
              <p className="text-muted-foreground text-xs">A department includes its divisions. Several count together.</p>
            </RailSection>
            {facetOpts.centers.length > 0 && (
              <RailSection label="Centers" summary={summarize(unitNames(["center:"]))} testId="portfolio-rail-centers">
                <RailChecklist name="unit" roomy options={facetOpts.centers} selected={p.units} searchPlaceholder="Search centers…" collapseAfter={6} countLabel="People" />
              </RailSection>
            )}
            <RailSection label="Primary institution" summary={instSummary} testId="portfolio-rail-inst">
              <RailChecklist name="inst" roomy options={instOptions} selected={p.insts} searchPlaceholder="Search institutions…" collapseAfter={5} countLabel="People" />
              <p className="text-muted-foreground text-xs">None checked = all. Narrows the org unit to its scholars at a checked institution.</p>
            </RailSection>
          </div>
        </RailToggleSection>
        <RailToggleSection
          title="Publications"
          summary={papersSummary}
          changed={p.areas.length > 0 || p.from !== defaults.from || p.to !== defaults.to}
          testId="portfolio-section-papers"
        >
          <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0" data-testid="portfolio-rail-years">
            <legend className="mb-1.5 p-0 text-[13px] font-medium">Published</legend>
            <div className="flex items-center gap-2 [&>select]:w-[5.5rem]">
              <select name="from" defaultValue={p.from} aria-label="From year" className={SELECT}>
                {years.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
              <span className="text-muted-foreground text-[13px]">to</span>
              <select name="to" defaultValue={p.to} aria-label="To year" className={SELECT}>
                {years.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </div>
          </fieldset>
          <div className={RAIL_GROUP_BODY}>
            <RailSection
              label="Research area"
              summary={p.areas.length === 0 ? "All research areas" : summarize(p.areas.map((a) => areaLabel.get(a) ?? a))}
              testId="portfolio-rail-area"
            >
              <RailChecklist name="area" roomy options={areaOptions} selected={p.areas} searchPlaceholder="Search research areas…" collapseAfter={8} />
              <p className="text-muted-foreground text-xs">
                A publication matches if it is in any of the chosen areas. None checked = all. Grants and trials count only once
                ReciterAI has placed them in an area.
              </p>
              {p.by === "area" && (
                <label className="border-apollo-rail-border flex cursor-pointer items-center justify-between gap-3 border-t pt-2.5 text-sm">
                  Only areas with a gap
                  <input type="checkbox" name="gaps" value="1" defaultChecked={p.gaps} className="accent-apollo-maroon size-4" data-testid="portfolio-rail-gaps" />
                </label>
              )}
            </RailSection>
          </div>
        </RailToggleSection>
        {/* No-JS fallback (and Enter in the lookup box); hidden once hydrated. */}
        <div className="px-[18px] pb-4 group-data-[hydrated=true]:hidden">
          <button type="submit" className="border-foreground/40 hover:bg-apollo-surface-2 rounded border px-3 py-1.5 text-sm">
            Apply
          </button>
        </div>
      </AutoSubmitForm>
      <nav aria-label="On this page" className="border-apollo-rail-border bg-apollo-rail sticky bottom-0 flex flex-wrap items-center gap-x-0.5 gap-y-0 rounded-b-[var(--apollo-radius-card)] border-t px-3 py-2">
        <span className={cn(EYEBROW, "mx-2 basis-full tracking-[0.08em]")}>On this page</span>
        {[
          ["#portfolio-summary", "Summary"],
          ["#activity", "Stage mix"],
          ["#units", p.units.length > 0 ? "Inside this unit" : "By unit or area"],
          ["#items", "Lists"],
        ].map(([to, label]) => (
          <a key={to} href={to} className="hover:bg-apollo-rail-hover text-apollo-ink-2 rounded-md px-2 py-1 text-[13px] whitespace-nowrap">
            {label}
          </a>
        ))}
      </nav>
    </ReportRail>
  );

  // Stage mix over time: a row per year, then all of WCM for comparison on a
  // unit view, else every year together.
  const wcmBaseline = p.units.length > 0;
  // Whose stages the chart and the table show: publications, clinical trials or grants.
  const pubsAct = p.act === "pubs";
  const actLabel = STAGE_ACTIVITY_LABELS[p.act];
  const actNoun = actLabel.toLowerCase();
  const actStages =
    p.act === "trials" ? data.trialStages : p.act === "grants" ? data.grantStages : { all: data.all, baseline: data.baseline };
  const rowCounts = (r: PortfolioData["table"][number]) =>
    p.act === "trials" ? r.trialCounts : p.act === "grants" ? r.grantCounts : r.counts;
  const actItems = (q: Partial<PortfolioParams>, hash: string) =>
    STAGE_ACTIVITIES.map((k) => ({
      key: k,
      label: STAGE_ACTIVITY_LABELS[k],
      href: href({ ...q, act: k }, hash),
      on: p.act === k,
    }));
  /** A stage bar's reading: the staged shares and how many have a stage. */
  const mixAriaOf = (c: StageCounts, noun: string) => {
    if (stagedTotal(c) === 0) return `No ${noun} with a stage`;
    const s = stagedShares(c);
    return `${TRANSLATIONAL_STAGES.map((k) => `${code(k)} ${s[k]}%`).join(", ")}; stage assigned ${pct(stageAssignedShare(c))}`;
  };


  // Stage mix (spec J4): each activity's row, then its year rows (trials by start year).
  const thisYear = new Date().getUTCFullYear();
  type MixActivity = {
    k: "pubs" | "trials" | "grants";
    name: string;
    kind: PortfolioItemKind;
    view: PortfolioParams["view"];
    noun: [string, string];
    counts: StageCounts;
    /** The year rows' counts. */
    yearOf: (y: PortfolioData["byYear"][number]) => StageCounts;
    /** A segment's name: the stage, for trials with its trial phases. */
    segName: (k: TranslationalStage) => string;
    /** No item has a stage yet (grants until spec L): a dashed row, no years. */
    pending: boolean;
    /** All of WCM, on a unit's page (publications: the benchmark the page loads). */
    base: StageCounts | null;
    /** The T0 split of the activity (`y` null) or of one of its years; none for trials, or without the split. */
    t0: (y: PortfolioData["byYear"][number] | null) => T0Split | undefined;
    trend: ReturnType<typeof mixTrend>;
  };
  const mixActivity = (a: Omit<MixActivity, "trend" | "pending">): MixActivity => ({
    ...a,
    pending: stagedTotal(a.counts) === 0,
    trend: mixTrend(
      data.byYear.map((y) => ({ year: y.year, counts: a.yearOf(y) })),
      thisYear,
      a.k === "trials" ? (k) => `${code(k)} (${PHASE_OF_STAGE[k]})` : code,
      { steady: a.k === "trials" ? "Steady by start year" : "Steady each year", assigned: "stage assigned" },
    ),
  });
  const mixActivities: MixActivity[] = [
    mixActivity({ k: "pubs", name: "Publications", kind: "papers", view: "activities", noun: ["publication", "publications"], counts: data.all, yearOf: (y) => y.counts, segName: (k) => `${code(k)} ${TRANSLATIONAL_STAGE_LABELS[k]}`, base: wcmBaseline ? data.baseline : null, t0: (y) => (y ? y.t0 : data.t0)?.pubs }),
    mixActivity({ k: "trials", name: "Clinical trials", kind: "trials", view: "trials", noun: ["clinical trial", "clinical trials"], counts: data.trialStages.all, yearOf: (y) => y.trialStarts, segName: (k) => `${code(k)} (${PHASE_OF_STAGE[k]})`, base: null, t0: () => undefined }),
    mixActivity({ k: "grants", name: "Grants", kind: "grants", view: "grants", noun: ["grant", "grants"], counts: data.grantStages.all, yearOf: (y) => y.grantCounts, segName: (k) => `${code(k)} ${TRANSLATIONAL_STAGE_LABELS[k]}`, base: null, t0: (y) => (y ? y.t0 : data.t0)?.grants }),
  ];
  /** A row's "Selected stages" cell: "All stages" with no pick; else the picked
   *  stages and, where they are one unbroken run, their combined share (the
   *  figure the bar's own label carried; a pick that skips a stage has none). */
  const selectedShare = (c: StageCounts) => {
    if (p.stages.length === 0) return "All stages";
    const pick = TRANSLATIONAL_STAGES.filter((k) => p.stages.includes(k));
    if (stagedTotal(c) === 0) return "–";
    const ex = exactStagedShares(c);
    return isAdjacentRun(pick, TRANSLATIONAL_STAGES) ? `${selectionLabel(pick)} ${Math.round(pick.reduce((t, k) => t + ex[k], 0))}%` : selectionLabel(pick);
  };
  /** One row of Stage mix: the activity (`y` null) or one of its years. */
  const mixRow = (a: MixActivity, y: PortfolioData["byYear"][number] | null) => {
    const c = y ? a.yearOf(y) : a.counts;
    const n = countsTotal(c);
    const staged = stagedTotal(c);
    const cov = stageAssignedShare(c);
    const ex = exactStagedShares(c);
    const when = y ? String(y.year) : yearsLabel;
    const narrowed = y !== null && p.from === y.year && p.to === y.year;
    const scope = y ? { from: y.year, to: y.year } : {};
    const t0 = a.t0(y);
    const segment = (k: TranslationalStage, width: string, fill: React.ReactNode, part?: T0Substage) => {
      if (part && t0) {
        // A part of T0: its own count, hover and list. T0 items with no label are drawn with Mechanism and discovery.
        const n = part === "animal" ? t0.parts.animal : c.T0 - t0.parts.animal;
        const name = `${code(k)} ${T0_SUBSTAGE_LABELS[part]}`;
        const share = pct((n / staged) * 100);
        const partLines = [
          `${n.toLocaleString()} ${n === 1 ? a.noun[0] : a.noun[1]} (${share} of staged), ${when}`,
          T0_SUBSTAGE_DEFINITIONS[part],
          ...(part === "mech" && t0.parts.unlabelled > 0 ? [`Includes not labelled: ${t0.parts.unlabelled.toLocaleString()}`] : []),
        ];
        return (
          <HoverTooltip wide text={`${name}: ${partLines[0]}`} body={<TipBody title={name} lines={partLines} action="Click for the list" />} triggerStyle={{ width }}>
            <PanelCount
              n={n}
              className="relative flex size-full items-center justify-center text-xs font-medium no-underline hover:no-underline"
              style={{ color: STAGE_FILL[k].ink }}
              label={`${name}, ${when}: ${n.toLocaleString()} ${n === 1 ? a.noun[0] : a.noun[1]}, ${share}`}
              testId={`portfolio-mix-${a.k}-${y ? y.year : "all"}-${k}-${part}`}
              spec={{
                key: `mix-${a.k}-${y ? y.year : "all"}-${k}-${part}`,
                title: `${a.name}, ${when}: ${name}`,
                note: when,
                kind: "items",
                n,
                noun: a.noun,
                url: `${ITEMS_PATH}?${portfolioQueryString({ ...p, page: 1, stages: [k], ...scope })}&kind=${a.kind}&part=${part}`,
                // The list tabs filter by stage, not by part: no tab lists exactly these.
                link: null,
              }}
            >
              {fill}
            </PanelCount>
          </HoverTooltip>
        );
      }
      const lines = [
        `${a.name}${y ? `${a.k === "trials" ? " starting in" : ","} ${y.year}` : `, ${yearsLabel}`}: ${pct(ex[k])} of ${staged.toLocaleString()} with a stage (${c[k].toLocaleString()})`,
        ...(a.base && stagedTotal(a.base) > 0
          ? (() => {
              const b = exactStagedShares(a.base)[k];
              const d = Math.round(ex[k] - b);
              return [`All of WCM ${pct(b)} (${d > 0 ? "+" : d < 0 ? "−" : "±"}${Math.abs(d)} points)`];
            })()
          : []),
      ];
      return (
        <HoverTooltip wide text={`${a.segName(k)}: ${lines[0]}`} body={<TipBody title={a.segName(k)} lines={lines} action="Click for the list" />} triggerStyle={{ width }}>
          <PanelCount
            n={c[k]}
            className="relative flex size-full items-center justify-center text-xs font-medium no-underline hover:no-underline"
            style={{ color: STAGE_FILL[k].ink }}
            label={`${a.segName(k)}, ${when}: ${c[k].toLocaleString()} ${c[k] === 1 ? a.noun[0] : a.noun[1]}, ${pct(ex[k])}`}
            testId={`portfolio-mix-${a.k}-${y ? y.year : "all"}-${k}`}
            spec={{
              key: `mix-${a.k}-${y ? y.year : "all"}-${k}`,
              title: `${a.name}, ${when}: ${a.segName(k)}`,
              note: y && a.k === "trials" ? `Starting in ${y.year}` : when,
              kind: "items",
              n: c[k],
              noun: a.noun,
              url: `${ITEMS_PATH}?${portfolioQueryString({ ...p, page: 1, stages: [k], ...scope })}&kind=${a.kind}${y && a.k === "trials" ? "&start=1" : ""}`,
              // A trial year counts starts; the Trials tab lists trials active in the years.
              link: y && a.k === "trials" ? null : { href: href({ view: a.view, stages: [k], ...scope }, "#items"), label: `Open the ${a.noun[1]} list` },
            }}
          >
            {fill}
          </PanelCount>
        </HoverTooltip>
      );
    };
    return (
      <div
        key={y ? y.year : "all"}
        role="row"
        className="grid grid-cols-[minmax(0,1fr)] items-center gap-x-4 gap-y-1 sm:grid-cols-[150px_minmax(0,1fr)_130px_150px]"
        data-testid={y ? `portfolio-mix-year-${a.k}-${y.year}` : undefined}
      >
        <span role="rowheader" className="text-[13px]">
          {y ? (
            <HoverTooltip text={narrowed ? "Show every year again" : `Narrow the page to ${y.year}`}>
              <Link
                href={narrowed ? href({ from: defaults.from, to: defaults.to }) : href(scope)}
                aria-current={narrowed ? "true" : undefined}
                className={cn(LINK, "tabular-nums", narrowed && "font-semibold underline")}
              >
                {y.year}
                {y.year === thisYear && <span className="text-muted-foreground ml-1 text-xs">to date</span>}
              </Link>
            </HoverTooltip>
          ) : (
            <span className="flex items-baseline gap-2">
              <span className="font-medium">{a.name}</span>
              <span className="text-muted-foreground text-xs tabular-nums">
                {/* The activity's tile count, every stage: the same list. */}
                <PanelCount
                  n={n}
                  className=""
                  label={`${n.toLocaleString()} ${n === 1 ? a.noun[0] : a.noun[1]}, ${yearsLabel}`}
                  testId={`portfolio-mix-total-${a.k}`}
                  spec={{
                    key: `mix-${a.k}-all-total`,
                    title: a.name,
                    note: yearsLabel,
                    kind: "items",
                    n,
                    noun: a.noun,
                    url: `${ITEMS_PATH}?${portfolioQueryString({ ...p, page: 1, stages: [] })}&kind=${a.kind}`,
                    link: { href: href({ view: a.view, stages: [] }, "#items"), label: `Open the ${a.noun[1]} list` },
                  }}
                />
              </span>
            </span>
          )}
        </span>
        <span role="cell" aria-label={a.pending ? undefined : mixAriaOf(c, a.noun[1])}>
          {a.pending && !y ? (
            <span className="text-muted-foreground flex h-7 items-center rounded border border-dashed px-3 text-[13px]" data-testid={`portfolio-mix-pending-${a.k}`}>
              {a.k === "grants" ? "Grant stages are on the way" : `No ${a.noun[1]} with a stage`}
            </span>
          ) : staged > 0 ? (
            <MixBar counts={c} picked={p.stages} height={y ? 18 : 28} pickLabel={false} segment={segment} t0={t0?.parts} />
          ) : (
            <span className="text-muted-foreground text-[13px]">No {a.noun[1]} with a stage</span>
          )}
        </span>
        {/* The picked stages' combined share, beside the bar and never over it. */}
        <span
          role="cell"
          className={cn("tabular-nums", y ? "text-apollo-ink-2 text-xs" : "text-[13px] font-medium", p.stages.length === 0 && "max-sm:hidden")}
          data-testid={`portfolio-mix-selected-${a.k}-${y ? y.year : "all"}`}
        >
          {selectedShare(c)}
        </span>
        <span role="cell" className="max-sm:hidden">
          <HoverTooltip text={`${a.name}, ${when}: ${n > 0 ? pct(cov) : "none"} have a stage`}>
            <span tabIndex={0} className="flex items-center gap-2.5 rounded-sm">
              <span className="bg-apollo-surface-2 h-1.5 grow rounded-[3px]" aria-hidden>
                <span className="block h-1.5 rounded-[3px]" style={{ width: `${cov}%`, background: COVERAGE }} />
              </span>
              <span className="w-10 text-right text-[13px] tabular-nums">{n > 0 ? pct(cov) : "–"}</span>
            </span>
          </HoverTooltip>
        </span>
      </div>
    );
  };

  /** "Tests a therapy" under an activity's row (the T0 split): a marker, not a
   *  stage, so a count of the T0 and of the T1 items, each opening its list. */
  const therapyLine = (a: MixActivity) => {
    const t = a.t0(null);
    if (!t || a.pending || a.counts.T0 + a.counts.T1 === 0) return null;
    const count = (k: "T0" | "T1") => (
      <PanelCount
        n={t.therapy[k]}
        className=""
        label={`${t.therapy[k].toLocaleString()} of ${a.counts[k].toLocaleString()} ${k} ${a.noun[1]} test a therapy, ${yearsLabel}`}
        testId={`portfolio-therapy-${a.k}-${k}`}
        spec={{
          key: `therapy-${a.k}-${k}`,
          title: `${a.name}, ${yearsLabel}: ${k}, ${THERAPY_LABEL.toLowerCase()}`,
          note: yearsLabel,
          kind: "items",
          n: t.therapy[k],
          noun: a.noun,
          url: `${ITEMS_PATH}?${portfolioQueryString({ ...p, page: 1, stages: [k] })}&kind=${a.kind}&${THERAPY_PARAM}=1`,
          link: null,
        }}
      />
    );
    return (
      <div className="text-apollo-ink-2 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] sm:pl-[166px]" data-testid={`portfolio-therapy-${a.k}`}>
        <HoverTooltip wide text={`${THERAPY_LABEL}: ${THERAPY_DEFINITION}`}>
          <span tabIndex={0} className="rounded-full">
            <SubstageTags therapy />
          </span>
        </HoverTooltip>
        <span>
          {count("T0")} of {a.counts.T0.toLocaleString()} T0 {a.noun[1]}
        </span>
        <span aria-hidden>·</span>
        <span>
          {count("T1")} of {a.counts.T1.toLocaleString()} T1
        </span>
      </div>
    );
  };

  // The unit table.
  const tab = UNIT_TABS[p.by];
  const state = data.page.state;
  const disabledTabs = disabledUnitTabs(p);
  const actOf = (pubs: StageCounts, grants: StageCounts, trials: StageCounts) =>
    p.act === "trials" ? trials : p.act === "grants" ? grants : pubs;
  /** The T0 split of the series the table shows; trials have none. */
  const actT0 = (t: T0Pair | undefined) => (p.act === "grants" ? t?.grants : p.act === "pubs" ? t?.pubs : undefined);
  // The pinned rows (spec M): the page's own scope first, then all of WCM for comparison.
  const scopeLabel =
    state.kind === "unit"
      ? unitName
      : state.kind === "area"
        ? [unitName, areaLabel.get(state.area) ?? state.area].filter(Boolean).join(" · ")
        : state.kind === "wcm"
          ? p.insts.length > 0
            ? instSummary
            : "All of WCM"
          : "This selection";
  const refRows: RefRowProps[] = [
    {
      key: "scope",
      label: scopeLabel,
      note: null,
      pubs: countsTotal(data.all),
      grants: data.grants,
      trials: data.trials,
      counts: actOf(data.all, data.grantStages.all, data.trialStages.all),
      t0: actT0(data.t0)?.parts,
      muted: false,
      listHref: (v) => href({ view: v, stages: [] }, "#items"),
      itemsUrl: (kind) => `${ITEMS_PATH}?${portfolioQueryString({ ...p, page: 1, stages: [] })}&kind=${kind}`,
      yearsLabel,
    },
    ...(data.page.reference
      ? [
          {
            key: "wcm",
            label: "All of WCM",
            note: "For comparison",
            pubs: countsTotal(data.page.reference.pubs),
            grants: countsTotal(data.page.reference.grants),
            trials: countsTotal(data.page.reference.trials),
            counts: actOf(data.page.reference.pubs, data.page.reference.grants, data.page.reference.trials),
            t0: actT0(data.page.reference.t0)?.parts,
            muted: true,
            listHref: (v: "activities" | "grants" | "trials") =>
              // All of WCM lists under its own default breakdown, not this page's.
              `${basePath}?${portfolioQueryString({ ...p, units: [], insts: [], areas: [], by: defaultUnitTab({ units: [], areas: [] }), view: v, stages: [], page: 1 })}#items`,
            // The same scope as the row's counts (`refP` in the loader): no unit, institution or area.
            itemsUrl: (kind: PortfolioItemKind) => `${ITEMS_PATH}?${portfolioQueryString({ ...p, units: [], insts: [], areas: [], by: defaultUnitTab({ units: [], areas: [] }), stages: [], page: 1 })}&kind=${kind}`,
            yearsLabel,
          },
        ]
      : []),
  ];
  const overall = exactStagedShares(actStages.all);
  const tableRows = p.allRows ? data.table : data.table.slice(0, TABLE_PREVIEW_ROWS);
  const rowNoun = tab.label.toLowerCase();
  // Sorting (spec J6): a column header, else the stage focus, else Publications.
  const sortedBy: TableSort | "stage" = p.tsort ?? (hasSel ? "stage" : "pubs");
  const SORT_NAMES: Record<TableSort, string> = { pubs: "Publications", grants: "Grants", trials: "Trials", assigned: "Stage assigned" };
  const sortNote = `sorted by ${sortedBy === "stage" ? `share in ${stagesLabel(p.stages)}` : SORT_NAMES[sortedBy].toLowerCase()}`;
  /** A sortable header: a link that sorts by it, largest first. */
  const sortHead = (col: TableSort, className: string) => (
    <th scope="col" aria-sort={sortedBy === col ? "descending" : undefined} className={cn("px-2.5 py-2.5 font-medium tracking-[0.03em] whitespace-nowrap uppercase", className)}>
      <HoverTooltip text={`Sort by ${SORT_NAMES[col]}, largest first`}>
        <Link href={href({ tsort: col }, "#units")} className={cn("hover:underline", sortedBy === col && "text-foreground font-semibold")} data-testid={`portfolio-table-sort-${col}`}>
          {SORT_NAMES[col]}
        </Link>
      </HoverTooltip>
    </th>
  );
  // A focused unbroken run: the reference's combined share marks every bar (spec J6).
  const run = hasSel && isAdjacentRun(p.stages, TRANSLATIONAL_STAGES);
  const notch = run ? p.stages.reduce((n, k) => n + overall[k], 0) : undefined;
  const actNouns: [string, string] = pubsAct ? ["publication", "publications"] : p.act === "trials" ? ["clinical trial", "clinical trials"] : ["grant", "grants"];
  const actKind: PortfolioItemKind = p.act === "pubs" ? "papers" : p.act;
  /** A row's list at one stage: its publications (or under `act` its trials or grants). */
  const stageListLink = (k: TranslationalStage, rowHref: string) => {
    const q = new URLSearchParams(rowHref);
    for (const x of ["stage", "page"]) q.delete(x);
    q.append("stage", k);
    q.set("view", pubsAct ? "activities" : p.act);
    return `${basePath}?${q}#items`;
  };
  /** A row's whole Grants or Trials list (every stage, as the count is). */
  const listLink = (v: "activities" | "grants" | "trials", rowHref: string) => {
    const q = new URLSearchParams(rowHref);
    q.set("view", v);
    q.delete("stage");
    q.delete("page");
    return `${basePath}?${q}#items`;
  };
  /** A row's count opens its list in the side panel only where the row's own
   *  query string is the row's scope: not under a page unit (the row's unit
   *  replaces it, while the count sits inside it) nor an area filter on the
   *  Research areas tab.
   *  ponytail: those keep the list-tab link; an AND unit parameter (like `inst`) would let them open the panel too. */
  const rowPanel = p.units.length === 0 && !(p.by === "area" && p.areas.length > 0);
  /** The side-panel list behind a row's count: every stage, as the count is. */
  const rowItemsUrl = (kind: "papers" | "grants" | "trials", rowHref: string) => {
    const q = new URLSearchParams(rowHref);
    for (const k of ["stage", "page", "view"]) q.delete(k);
    q.set("kind", kind);
    return `${ITEMS_PATH}?${q}`;
  };

  // The list.
  const listTotal = {
    scholars: data.scholars.total,
    activities: data.activities.total,
    grants: data.grantList.total,
    trials: data.trialList.total,
  }[p.view];
  const pages = Math.max(1, Math.ceil(listTotal / PORTFOLIO_PAGE_SIZE));
  const fromN = listTotal === 0 ? 0 : (p.page - 1) * PORTFOLIO_PAGE_SIZE + 1;
  const toN = Math.min(listTotal, p.page * PORTFOLIO_PAGE_SIZE);
  const noun = { scholars: "scholars", activities: "publications", grants: "grants", trials: "clinical trials" }[p.view];
  const rangeLabel =
    listTotal === 0 ? `No ${noun} match` : `${fromN.toLocaleString()} to ${toN.toLocaleString()} of ${listTotal.toLocaleString()}`;
  const searchHref = (() => {
    const q = new URLSearchParams({ type: "publications", yearMin: String(p.from), yearMax: String(p.to) });
    for (const s of p.stages) q.append("translationalStage", s);
    return `/search?${q}`;
  })();
  // The list's rule as the code applies it (`rankScholars`): the minimum is
  // counted in the picked stages, so a pick shortens the list.
  const counted = `${hasSel ? stagesLabel(p.stages) : "staged"} publications`;
  const scholarOrder = {
    staged: "most staged publications first",
    selected: `most ${counted} first`,
    trials: `most clinical trials first; the list still includes only scholars with ${MIN_SCHOLAR_ACTIVITIES} or more ${counted}`,
    grants: `most grants first; the list still includes only scholars with ${MIN_SCHOLAR_ACTIVITIES} or more ${counted}`,
    sgrants: `most staged grants first; the list still includes only scholars with ${MIN_SCHOLAR_ACTIVITIES} or more ${counted}`,
    name: "by surname",
  }[p.sort];
  // Policy: a scholar list over the export cap is never printed (the spreadsheet omits it too).
  const printScholars = data.scholars.total <= SCHOLAR_EXPORT_CAP;

  // The page's own header (spec M): a unit's or a research area's name in place
  // of the report's, with its breadcrumb beside "All reports".
  const st = data.page.state;
  // The filter chips: the unit or research area a page is about stays on it.
  const scope = portfolioScopeItems(
    p,
    { units: choices.labels, areas: areaLabel, type: typeLabel, inst: instLabel },
    undefined,
    href,
    st.kind === "unit" ? "units" : st.kind === "area" ? "areas" : null,
  );
  const small = stagedTotal(data.all) < MIN_STABLE_STAGED;
  const crumbSep = (
    <span aria-hidden className="text-muted-foreground">
      ›
    </span>
  );
  const parentDept =
    st.kind === "unit" && st.type === "div"
      ? choices.facets.departments.find((d) => d.divisions.some((v) => v.value === st.unit))
      : undefined;
  const pageHref = (q: Partial<PortfolioParams>) => {
    const next = { ...p, page: 1, ...q };
    return `${basePath}?${portfolioQueryString({ ...next, by: q.by ?? defaultUnitTab(next) })}`;
  };
  const related =
    st.kind === "unit" || st.kind === "area" ? (
      <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-x-1.5" data-testid="portfolio-breadcrumb">
        <span aria-hidden className="text-muted-foreground">
          ·
        </span>
        <Link href={pageHref({ units: [], areas: [], insts: [] })} className={LINK}>
          All of WCM
        </Link>
        {crumbSep}
        {st.kind === "area" ? (
          <>
            <Link href={pageHref({ units: [], areas: [], insts: [], by: "area" })} className={LINK}>
              Research areas
            </Link>
            {crumbSep}
            <span aria-current="page" className="text-muted-foreground">
              {areaLabel.get(st.area) ?? st.area}
            </span>
          </>
        ) : (
          <>
            {parentDept && (
              <>
                <Link href={pageHref({ units: [parentDept.value] })} className={LINK}>
                  {parentDept.label}
                </Link>
                {crumbSep}
              </>
            )}
            <span aria-current="page" className="text-muted-foreground">
              {(choices.labels.get(st.unit) ?? st.unit).replace(parentDept ? ` (${parentDept.label})` : "", "")}
            </span>
          </>
        )}
      </nav>
    ) : undefined;
  const caution = small && (
    <p className="m-0 text-[13px] text-[#8a5a00] dark:text-[#e3b866]" data-testid="portfolio-small-unit">
      Fewer than {MIN_STABLE_STAGED} staged publications; shares are unstable.
    </p>
  );
  // The header renders the `<h1>` and the eyebrow naming the report; the body
  // gives the name and the facts under the definition line.
  const heading: ReportRender["heading"] =
    st.kind === "unit"
      ? {
          title: (choices.labels.get(st.unit) ?? st.unit).replace(parentDept ? ` (${parentDept.label})` : "", ""),
          below: caution ? <div className="mt-2" data-testid="portfolio-unit-heading">{caution}</div> : undefined,
        }
      : st.kind === "area"
        ? {
            title: areaLabel.get(st.area) ?? st.area,
            below: caution ? <div className="mt-2" data-testid="portfolio-area-heading">{caution}</div> : undefined,
          }
        : undefined;

  return {
    heading,
    related,
    subtitle:
      "Where publications, clinical trials and grants sit between basic research and population health, and who does the work.",
    about: (
      <AboutEntries
        testId="portfolio-about"
        entries={[
          ["Scholar list", "Describes where someone's work sits between the stages, not its quality."],
          ["Stage definitions", <StageDefinitions key="defs" />],
          [
            "Stages",
            <>
              Assigned by ReCiterAI from each abstract or summary; nobody reviews them by hand. A stage counts only when the model
              was not unsure, so low-confidence and out-of-spectrum publications have no stage. Corrections are made in ReCiter.{" "}
              <a href={methodologyHref("translationalStage")} className={cn(LINK, "print:hidden")}>
                How stages are defined
              </a>
            </>,
          ],
          ...(split
            ? ([
                [
                  "T0 in two parts",
                  <>
                    {T0_SUBSTAGES.map((k) => (
                      <span key={k} className="block">
                        <b className="text-foreground font-semibold">{T0_SUBSTAGE_LABELS[k]}:</b> {T0_SUBSTAGE_DEFINITIONS[k]}
                      </span>
                    ))}
                    <span className="block">
                      <b className="text-foreground font-semibold">{THERAPY_LABEL}:</b> {THERAPY_DEFINITION}
                    </span>
                    <span className="block">{T0_SUBSTAGE_LIMIT}</span>
                    <span className="block">{T0_SUBSTAGE_INTERNAL_NOTE}</span>
                  </>,
                ],
              ] as [string, React.ReactNode][])
            : []),
          // The entry's own term is the label, and the stage rule says where a trial's stage comes from.
          ["Clinical trials", `${unlabelled(TRIAL_RULE).replace(/ Its stage [^.]*\.$/, "")} ${TRIAL_STAGE_RULE}`],
          ["Grants", `${unlabelled(GRANT_RULE)} ${GRANT_STAGE_RULE}`],
          [
            "Counting",
            `${COUNTING_RULE} Shares are among items with a stage, so each row adds up to 100%; Stage assigned shows how many have one. ${ACTIVITY_AREA_RULE}`,
          ],
          [
            "Research areas",
            "Assigned to publications by ReCiterAI. A publication can be in several areas, so areas overlap and their counts don't add up to the total. An area's page counts the departments of the area's WCM authors the same way.",
          ],
          [
            "Units",
            "A department, division or center gets the same page as All of WCM, at its own scope. It shows where that unit's work sits; it is not a ranking of units or a review of their leadership.",
          ],
        ]}
      />
    ),
    aside: <PortfolioDownloadMenu xlsxHref={`/api/edit/reports/translational-portfolio?${portfolioQueryString({ ...p, page: 1 })}`} />,
    main: (
      <div className="[print-color-adjust:exact]" data-testid="portfolio-report">
        <ScrollToHash />
        {/* A publication's title opens the publication modal, as elsewhere in the console. */}
        <PublicationModalProvider>
        <CountPanelProvider query={portfolioQueryString({ ...p, page: 1 })} articles={{}}>
        <ReportLayout rail={rail}>
          <div className="flex min-w-0 flex-col gap-6">
            <div className="lg:hidden print:hidden">
              <FiltersSheet
                activeCount={p.units.length + (isDefaultPersonTypes(p.types, p.units) ? 0 : Math.max(1, p.types.length)) + p.insts.length + p.areas.length + (p.from !== defaults.from || p.to !== defaults.to ? 1 : 0)}
                testId="portfolio-filters-sheet"
              >
                {rail}
              </FiltersSheet>
            </div>

            <KeepScroll />

            {/* The filters, directly above the headline numbers. */}
            <FilterChips chips={scope} testId="portfolio-scope-line" />

            {/* Summary tiles (spec J3): each figure opens its list in the side panel. */}
            {/* The reach tile carries the most text; a wider column keeps the row short. */}
            <section
              id="portfolio-summary"
              aria-label="Summary"
              className={cn(
                "bg-apollo-surface border-apollo-border grid scroll-mt-36 grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-x-7 gap-y-5 rounded-xl border px-[26px] py-[22px]",
                reach && "lg:grid-cols-[1fr_1fr_1fr_1.6fr]",
              )}
              data-testid="portfolio-tiles"
            >
              {(
                [
                  {
                    kind: "papers",
                    name: "Publications",
                    n: total,
                    noun: ["publication", "publications"],
                    counts: data.all,
                    // Every tile follows the stage pick; grants only once a grant in scope has a stage (spec L).
                    follows: true,
                    none: "No publications have a stage",
                    tail: "",
                    about: "Research articles with a WCM author in scope.",
                    view: "activities",
                  },
                  {
                    kind: "trials",
                    name: "Clinical trials",
                    n: data.trials,
                    noun: ["clinical trial", "clinical trials"],
                    counts: data.trialStages.all,
                    follows: true,
                    none: "No clinical trials have a stage",
                    tail: p.areas.length > 0 ? ". Only trials with a research area" : "",
                    about: "Trials active in these years; a trial's stage comes from its trial phase.",
                    view: "trials",
                  },
                  {
                    kind: "grants",
                    name: "Grants",
                    n: data.grants,
                    noun: ["grant", "grants"],
                    counts: data.grantStages.all,
                    follows: grantStaged,
                    none: "Stages coming",
                    tail: p.areas.length > 0 ? ". Only grants with a research area" : "",
                    about: "Active in these years, as PI, Co-PI or subaward PI.",
                    view: "grants",
                  },
                ] as const
              )
                .map((t) => {
                  const sel = hasSel && t.follows;
                  const staged = stagedTotal(t.counts);
                  const n = sel ? countsIn(t.counts, p.stages) : t.n;
                  // The sub-line describes the number above it: the picked stages' share of the staged, else how many have a stage.
                  const sub =
                    staged === 0
                      ? t.none
                      : sel
                        ? `${pct((n / staged) * 100)} of ${t.noun[1]} with a stage`
                        : `${pct(stageAssignedShare(t.counts))} have a stage`;
                  return { ...t, n, sub: `${sub}${t.tail}`, label: sel ? `${t.name} in ${stagesLabel(p.stages)}` : t.name, stages: sel ? {} : { stages: [] } };
                })
                .map((t) => (
                <Tile
                  key={t.kind}
                  label={t.label}
                  value={
                    <HoverTooltip
                      wide
                      text={`${t.label}: ${t.n.toLocaleString()}`}
                      body={<TipBody title={t.label} lines={[`${t.n.toLocaleString()} ${t.n === 1 ? t.noun[0] : t.noun[1]}, ${yearsLabel}`, t.about, t.sub]} action="Click for the list" />}
                    >
                      <PanelCount
                        n={t.n}
                        className=""
                        label={`${t.n.toLocaleString()} ${t.n === 1 ? t.noun[0] : t.noun[1]}, ${yearsLabel}`}
                        testId={`portfolio-tile-${t.kind}`}
                        spec={{
                          key: `tile-${t.kind}`,
                          title: t.label,
                          note: yearsLabel,
                          kind: "items",
                          n: t.n,
                          noun: [t.noun[0], t.noun[1]],
                          url: `${ITEMS_PATH}?${portfolioQueryString({ ...p, page: 1, ...t.stages })}&kind=${t.kind}`,
                          link: { href: href({ view: t.view, ...t.stages }, "#items"), label: `Open the ${t.noun[1]} list` },
                        }}
                      />
                    </HoverTooltip>
                  }
                  sub={t.sub}
                />
              ))}
              {reach && reach.total > 0 && (
                <Tile
                  label="T0 and T1 cited downstream"
                  value={
                    <HoverTooltip
                      wide
                      text={`T0 and T1 cited downstream: ${reach.cited.toLocaleString()} of ${reach.total.toLocaleString()}`}
                      body={
                        <TipBody
                          title="T0 and T1 cited downstream"
                          lines={[
                            `${reach.cited.toLocaleString()} of ${reach.total.toLocaleString()} T0 and T1 publications (${pct((reach.cited / reach.total) * 100)}) are cited by ${reachPhrase(REACH_TYPES)}.`,
                            ...(reach.parts.length > 0
                              ? [reach.parts.map((x, i) => `${x.papers.toLocaleString()} ${i === 0 ? x.label : x.label.replace(/^cited /, "")}`).join("; ") + "."]
                              : []),
                            "Counted as in the Downstream reach report; citing work by a publication's own authors is not counted.",
                          ]}
                          action="Click for the list in the Downstream reach report"
                        />
                      }
                    >
                      <span>
                        <Link
                          href={reach.citedHref}
                          aria-label={`${reach.cited.toLocaleString()} T0 and T1 publications cited downstream, in the Downstream reach report`}
                          className="text-apollo-slate hover:underline"
                          data-testid="portfolio-reach-cited"
                        >
                          {reach.cited.toLocaleString()}
                        </Link>{" "}
                        <span className="text-muted-foreground text-lg font-normal whitespace-nowrap">
                          of{" "}
                          <Link
                            href={reach.totalHref}
                            aria-label={`${reach.total.toLocaleString()} T0 and T1 publications in scope, in the Downstream reach report`}
                            className="text-apollo-slate hover:underline"
                            data-testid="portfolio-reach-total"
                          >
                            {reach.total.toLocaleString()}
                          </Link>{" "}
                          ({pct((reach.cited / reach.total) * 100)})
                        </span>
                      </span>
                    </HoverTooltip>
                  }
                  sub={
                    <span className="flex flex-col gap-0.5">
                      {/* The T0 split: T0's two parts and T1, each cited of total, in place of the split line. */}
                      {reach.byPart && (
                        <span className="grid grid-cols-[auto_auto_auto] justify-start gap-x-3.5 gap-y-0.5 tabular-nums" data-testid="portfolio-reach-parts">
                          {reach.byPart.map((x) => (
                            <Fragment key={x.key}>
                              <span>{x.label}</span>
                              <span className="text-right whitespace-nowrap">
                                <Link
                                  href={x.citedHref}
                                  aria-label={`${x.cited.toLocaleString()} ${x.label} publications cited downstream, in the Downstream reach report`}
                                  className={LINK}
                                  data-testid={`portfolio-reach-part-${x.key}-cited`}
                                >
                                  {x.cited.toLocaleString()}
                                </Link>{" "}
                                of{" "}
                                <Link
                                  href={x.totalHref}
                                  aria-label={`${x.total.toLocaleString()} ${x.label} publications in scope, in the Downstream reach report`}
                                  className={LINK}
                                  data-testid={`portfolio-reach-part-${x.key}-total`}
                                >
                                  {x.total.toLocaleString()}
                                </Link>
                              </span>
                              <span className="text-right">{x.total > 0 ? pct((x.cited / x.total) * 100) : "–"}</span>
                            </Fragment>
                          ))}
                        </span>
                      )}
                      {reach.byPart && <span>Each number opens its list in Downstream reach.</span>}
                      {/* Report 27's split line (Paul, 2026-11-30): each number opens its part there. */}
                      {!reach.byPart && reach.parts.length > 0 && (
                        <span data-testid="portfolio-reach-split">
                          {reach.parts.map((x, i) => (
                            <Fragment key={x.sub}>
                              {i > 0 && " · "}
                              <Link
                                href={x.href}
                                aria-label={`${x.papers.toLocaleString()} T0 and T1 ${x.papers === 1 ? "publication" : "publications"} ${x.label}, in the Downstream reach report`}
                                className={LINK}
                                data-testid={`portfolio-reach-split-${x.sub}`}
                              >
                                {x.papers.toLocaleString()}
                              </Link>{" "}
                              {i === 0 ? x.label : x.label.replace(/^cited /, "")}
                            </Fragment>
                          ))}
                        </span>
                      )}
                      <Link href={reach.openHref} className={LINK} data-testid="portfolio-reach-open">
                        Open in Downstream reach
                      </Link>
                    </span>
                  }
                />
              )}
            </section>

            {/* Stage mix (spec J4): one card, an activity per row, its years under it. */}
            <section id="activity" aria-labelledby="activity-h" className="bg-apollo-surface border-apollo-border flex scroll-mt-36 flex-col gap-3 rounded-xl border px-6 py-5 print:break-inside-avoid" data-testid="portfolio-by-activity">
              <div className="flex flex-col gap-1">
                {/* The page's one stage control (spec J2), on the card it colours. */}
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                  <h2 id="activity-h" className={H2}>
                    Stage mix, {yearsLabel}
                  </h2>
                  <StageKey
                    pinned={false}
                    selected={p.stages}
                    action={basePath}
                    qsFor={(next) => portfolioQueryString({ ...p, stages: next.filter((k): k is TranslationalStage => k !== "none"), page: 1 })}
                    testId="portfolio-stage-key"
                  />
                </div>
                <span className="text-muted-foreground text-[13px]">
                  Each row is 100% of its own items with a stage. Hover a segment for its count; click it for the list. Open &ldquo;By year&rdquo; to see whether a row is shifting.
                  {split && " T0 is shown in two parts."}
                </span>
              </div>
              {/* The card's one legend: full stage colours whatever the filter. */}
              <span className="text-apollo-ink-2 flex flex-wrap gap-x-4 gap-y-1 text-xs" data-testid="portfolio-mix-legend">
                {TRANSLATIONAL_STAGES.flatMap((k) =>
                  k === "T0" && split
                    ? // The T0 split: T0's two parts in place of its one entry.
                      T0_SUBSTAGES.map((part) => (
                        <span key={part} className="inline-flex items-center gap-1.5" data-testid={`portfolio-mix-legend-${part}`}>
                          <span aria-hidden className="inline-block size-3 shrink-0 rounded-[3px]" style={t0PartMark(part)} />
                          {stageName(k)}: {T0_SUBSTAGE_LABELS[part]}
                        </span>
                      ))
                    : [
                  <span key={k} className="inline-flex items-center gap-1.5">
                    <StageSwatch k={k} />
                    {/* Stage names, not trial phases: the legend serves every row. Trial phases stay on the trials row's hovers and trend. */}
                    {stageName(k)}
                  </span>,
                      ],
                )}
                {p.stages.length > 0 && (
                  <span className="inline-flex items-center gap-1.5" data-testid="portfolio-mix-legend-unselected">
                    <StageSwatch k="T2" unselected />
                    Not selected (edge keeps the stage color)
                  </span>
                )}
              </span>
              <div role="table" aria-label="Stage mix" className="flex flex-col gap-1.5">
                <div role="row" className={cn(EYEBROW, "grid grid-cols-[minmax(0,1fr)] gap-4 max-sm:hidden sm:grid-cols-[150px_minmax(0,1fr)_130px_150px]")}>
                  <span role="columnheader">Activity</span>
                  <span role="columnheader">Share of items with a stage</span>
                  <span role="columnheader">Selected stages</span>
                  <span role="columnheader">Stage assigned</span>
                </div>
                {mixActivities.map((a) => (
                  <div key={a.k} className="flex flex-col gap-1.5 border-t pt-3 first-of-type:border-t-0" data-testid={`portfolio-activity-${a.k}`}>
                    {mixRow(a, null)}
                    {therapyLine(a)}
                    {a.pending ? (
                      <span className="text-muted-foreground text-[13px]">By year opens here too once stages arrive.</span>
                    ) : (
                      <YearRowsToggle name={a.k} summary={a.trend?.moving ? <span data-testid={`portfolio-trend-${a.k}`}>{a.trend.text}</span> : null} defaultOpen={a.k !== "trials" && (a.trend?.moving ?? false)}>
                        {data.byYear.map((y) => mixRow(a, y))}
                      </YearRowsToggle>
                    )}
                  </div>
                ))}
              </div>
            </section>

            {/* The unit / research area table (spec J6): one stacked bar per row, the page's scope pinned. */}
            <ReportCard className="flex scroll-mt-36 flex-col gap-3 px-6 py-5 sm:px-6 sm:py-5">
              <div className="flex flex-col gap-2">
                <h2 className={cn(H2, "scroll-mt-36")} id="units">
                  By {tab.head === "Center or institute" ? "center" : tab.head.toLowerCase()}
                </h2>
                {/* The unit switch first: it decides what the rows are. */}
                <div className="flex flex-wrap items-center gap-3">
                  <Segmented
                    label="Break down by"
                    items={(Object.keys(UNIT_TABS) as UnitTab[]).map((k) => ({
                      key: k,
                      label: UNIT_TABS[k].label,
                      href: href({ by: k, gaps: false, allRows: false }, "#units"),
                      on: p.by === k,
                      disabled: disabledTabs.includes(k) ? `This page has no ${UNIT_TABS[k].label.toLowerCase()} below it` : undefined,
                    }))}
                  />
                  <span className="text-muted-foreground text-[13px]">Show</span>
                  <Segmented
                    label="Show"
                    items={actItems({}, "#units").map((t) =>
                      t.key === "grants" && !grantStaged && !t.on
                        ? { ...t, disabled: "Grant stages are on the way" }
                        : t,
                    )}
                  />
                </div>
                <span className="text-muted-foreground text-[13px]">
                  {actLabel}, {yearsLabel}, {sortNote}. Each bar is 100% of the row&rsquo;s {actNoun} with a stage, as in Stage mix above.
                  Grants and trials count each award or trial once per row.
                  {p.by === "div" && " A division's row counts its members, including hand-added ones."}
                  {p.by === "center" && " Center activities also count toward their members' departments, so rows here overlap."}
                  {state.kind === "area" &&
                    p.by !== "area" &&
                    " A publication counts in every department of its WCM authors, so rows can add up to more than the area's total."}
                </span>
              </div>
              {(run || (p.by === "area" && pubsAct)) && (
                <div className="text-muted-foreground flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs">
                  {run && (
                    <span className="inline-flex items-center gap-2">
                      <span aria-hidden className="inline-block h-3 w-0.5 rounded-[1px] bg-[#2a2421]" />
                      {scopeLabel}&rsquo;s {stagesLabel(p.stages)} share
                    </span>
                  )}
                  {p.by === "area" && pubsAct && (
                    <span className="inline-flex items-center gap-1.5">
                      <GapTag />
                      under {GAP_SHARE}% of an area&rsquo;s staged publications, for areas with {MIN_AREA_SIZE} or more
                    </span>
                  )}
                </div>
              )}
              <div className="border-apollo-border rounded-lg border min-[861px]:overflow-x-auto">
                <table className="w-full table-fixed border-collapse text-[13px] max-[860px]:block" data-testid="portfolio-table">
                  <caption className="sr-only">
                    Share of {actNoun} with a stage, by translational stage, by {tab.head.toLowerCase()}. {COUNTING_RULE}
                  </caption>
                  <thead className="max-[860px]:hidden">
                    <tr className="bg-apollo-surface-2 text-muted-foreground text-left text-xs">
                      <th scope="col" className="px-3 py-2.5 font-medium tracking-[0.05em] uppercase">
                        {tab.head}
                      </th>
                      {sortHead("pubs", "w-[100px] text-right")}
                      {sortHead("grants", "w-[72px] text-right")}
                      {sortHead("trials", "w-[76px] text-right")}
                      <th scope="col" aria-sort={sortedBy === "stage" ? "descending" : undefined} className="w-[34%] px-2.5 py-2.5 font-medium tracking-[0.03em] whitespace-nowrap uppercase">
                        Stage mix
                        {sortedBy === "stage" ? (
                          <span className="text-foreground font-semibold normal-case"> · sorted by {stagesLabel(p.stages)}</span>
                        ) : hasSel ? (
                          <>
                            {" · "}
                            <Link href={href({ tsort: null }, "#units")} className="normal-case hover:underline">
                              sort by {stagesLabel(p.stages)}
                            </Link>
                          </>
                        ) : null}
                      </th>
                      {sortHead("assigned", "w-[140px]")}
                    </tr>
                  </thead>
                  <tbody className="max-[860px]:block">
                    {refRows.map(({ key, ...r }) => (
                      <ReferenceRow key={key} {...r} stages={p.stages} notch={notch} />
                    ))}
                    {tableRows.map((r) => {
                      const rc = rowCounts(r);
                      const ex = exactStagedShares(rc);
                      const staged = stagedTotal(rc);
                      const cov = stageAssignedShare(rc);
                      const small = stagedTotal(r.counts) < SMALL_UNIT_STAGED;
                      const t0 = actT0(r.t0)?.parts;
                      const segment = (k: TranslationalStage, width: string, fill: React.ReactNode, part?: T0Substage) => {
                        // A part of T0 (the T0 split): its own count, hover and list; the stage's otherwise.
                        const inPart = part && t0 ? { part, n: part === "animal" ? t0.animal : rc.T0 - t0.animal } : null;
                        const n = inPart ? inPart.n : rc[k];
                        const name = inPart ? `${code(k)} ${T0_SUBSTAGE_LABELS[inPart.part]}` : code(k);
                        const id = inPart ? `${k}-${inPart.part}` : k;
                        const d = Math.round(ex[k] - overall[k]);
                        const line = inPart
                          ? `${n.toLocaleString()} ${n === 1 ? actNouns[0] : actNouns[1]} (${pct((n / staged) * 100)} of staged), ${yearsLabel}`
                          : `${pct(ex[k])} of ${staged.toLocaleString()} staged ${actNoun} are ${code(k)}`;
                        const cmp = inPart
                          ? [T0_SUBSTAGE_DEFINITIONS[inPart.part], ...(inPart.part === "mech" && t0 && t0.unlabelled > 0 ? [`Includes not labelled: ${t0.unlabelled.toLocaleString()}`] : [])]
                          : [`${scopeLabel} ${pct(overall[k])} (${d > 0 ? "+" : d < 0 ? "−" : "±"}${Math.abs(d)} points)`];
                        const cls = "relative flex size-full items-center justify-center text-xs font-medium tabular-nums";
                        const label = `${r.label}: ${n.toLocaleString()} ${name} ${n === 1 ? actNouns[0] : actNouns[1]}, ${pct(inPart ? (n / staged) * 100 : ex[k])}`;
                        return (
                          <HoverTooltip wide text={`${r.label}: ${line}; ${cmp.join("; ")}`} body={<TipBody title={inPart ? `${r.label}: ${name}` : r.label} lines={[line, ...cmp]} action="Click for the list" />} triggerStyle={{ width }}>
                            {rowPanel ? (
                              <PanelCount
                                n={n}
                                className={cn(cls, "no-underline hover:no-underline")}
                                style={{ color: STAGE_FILL[k].ink }}
                                label={label}
                                testId={`portfolio-table-seg-${r.key}-${id}`}
                                spec={{
                                  key: `unit-${r.key}-seg-${id}`,
                                  title: `${r.label}: ${name} ${actNouns[1]}`,
                                  note: yearsLabel,
                                  kind: "items",
                                  n,
                                  noun: actNouns,
                                  url: `${rowItemsUrl(actKind, r.href)}&stage=${k}${inPart ? `&part=${inPart.part}` : ""}`,
                                  // The list tabs filter by stage, not by part.
                                  link: inPart ? null : { href: stageListLink(k, r.href), label: `Open the ${actNouns[1]} list` },
                                }}
                              >
                                {fill}
                              </PanelCount>
                            ) : (
                              <Link href={stageListLink(k, r.href)} aria-label={label} className={cls} style={{ color: STAGE_FILL[k].ink }} data-testid={`portfolio-table-seg-${r.key}-${id}`}>
                                {fill}
                              </Link>
                            )}
                          </HoverTooltip>
                        );
                      };
                      return (
                        <tr
                          key={r.key}
                          className={cn("border-apollo-border border-t align-top max-[860px]:block max-[860px]:px-3 max-[860px]:py-2.5", small && "opacity-60")}
                          data-testid="portfolio-table-row"
                        >
                          <th scope="row" className="px-3 py-2.5 text-left font-normal break-words max-[860px]:block max-[860px]:p-0">
                            <HoverTooltip text={`Open ${r.label}'s page`} body={<TipBody title={r.label} action={`Click to open ${r.label}'s page`} />} triggerClassName="block">
                              <Link href={`${basePath}?${r.href}`} className={cn(LINK, "block")}>
                                {r.label}
                              </Link>
                            </HoverTooltip>
                            {r.note &&
                              (r.noteHref ? (
                                <Link href={`${basePath}?${r.noteHref}#items`} aria-label={`View ${r.note} in ${r.label}`} className={cn(LINK, "text-xs")}>
                                  {r.note}
                                </Link>
                              ) : (
                                <span className="text-muted-foreground text-xs">{r.note}</span>
                              ))}
                            {small && (
                              <span className="text-muted-foreground block text-xs" data-testid="portfolio-table-small">
                                Fewer than {SMALL_UNIT_STAGED} staged publications; shares are unstable
                              </span>
                            )}
                            {pubsAct && r.gaps.length > 0 && (
                              <span className="text-muted-foreground mt-0.5 flex items-center gap-1.5 text-xs">
                                <GapTag /> {r.gaps.map(code).join(", ")}
                              </span>
                            )}
                          </th>
                          {(
                            [
                              ["papers", countsTotal(r.counts), "publication", "publications"],
                              ["grants", r.grants, "grant", "grants"],
                              ["trials", r.trials, "clinical trial", "clinical trials"],
                            ] as const
                          ).map(([v, n, one, many]) => (
                            <td key={v} className="px-2.5 py-2.5 text-right tabular-nums max-[860px]:inline max-[860px]:p-0 max-[860px]:text-[13px]">
                              {n > 0 && !rowPanel ? (
                                <Link href={listLink(v === "papers" ? "activities" : v, r.href)} aria-label={`${n.toLocaleString()} ${many}, ${r.label}`} className="hover:underline">
                                  {n.toLocaleString()}
                                </Link>
                              ) : n > 0 ? (
                                <HoverTooltip text={`${r.label}: ${n.toLocaleString()} ${n === 1 ? one : many}`} body={<TipBody title={r.label} lines={[`${n.toLocaleString()} ${n === 1 ? one : many}, ${yearsLabel}`]} action="Click for the list" />}>
                                  <PanelCount
                                    n={n}
                                    className=""
                                    label={`${n.toLocaleString()} ${n === 1 ? one : many}, ${r.label}`}
                                    testId={`portfolio-table-${v}`}
                                    spec={{
                                      key: `unit-${r.key}-${v}`,
                                      title: `${r.label}: ${many}`,
                                      note: yearsLabel,
                                      kind: "items",
                                      n,
                                      noun: [one, many],
                                      url: rowItemsUrl(v, r.href),
                                      link: { href: listLink(v === "papers" ? "activities" : v, r.href), label: `Open the ${many} list` },
                                    }}
                                  />
                                </HoverTooltip>
                              ) : (
                                <span className="text-muted-foreground">–</span>
                              )}
                              {/* Stacked rows (under 860 px) read "6,689 publications · 974 grants · 1,238 trials". */}
                              <span className="min-[861px]:hidden">
                                {` ${v === "papers" ? "publications · " : v === "grants" ? "grants · " : "trials"}`}
                              </span>
                            </td>
                          ))}
                          <td className="px-2.5 py-2.5 max-[860px]:block max-[860px]:px-0 max-[860px]:pt-2 max-[860px]:pb-1">
                            {staged > 0 ? (
                              <MixBar counts={rc} picked={p.stages} height={22} named={false} minLabel={10} notch={notch} segment={segment} t0={t0} />
                            ) : (
                              <span className="text-muted-foreground">No {actNoun} with a stage</span>
                            )}
                          </td>
                          <td className="px-2.5 py-2.5 max-[860px]:block max-[860px]:p-0">
                            <HoverTooltip text={`${r.label}: ${countsTotal(rc) > 0 ? pct(cov) : "none"} of ${actNoun} have a stage`}>
                              <span tabIndex={0} className="block rounded-sm">
                                <span className="block tabular-nums">
                                  {countsTotal(rc) > 0 ? pct(cov) : "–"}
                                  <span className="min-[861px]:hidden"> have a stage</span>
                                </span>
                                <span className="max-[860px]:hidden">
                                  <ThinBar share={cov} color={COVERAGE} />
                                </span>
                              </span>
                            </HoverTooltip>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {data.table.length === 0 ? (
                <p className="text-muted-foreground text-sm">No {rowNoun} have publications in this scope.</p>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-muted-foreground text-[13px]">
                    Showing {tableRows.length.toLocaleString()} of {data.table.length.toLocaleString()} {rowNoun}
                    {p.gaps && p.by === "area" ? " with a gap" : ""}
                  </span>
                  {data.table.length > TABLE_PREVIEW_ROWS && (
                    <Button asChild variant="outline" size="sm" className="print:hidden">
                      <Link href={href({ allRows: !p.allRows }, "#units")} data-testid="portfolio-table-all">
                        {p.allRows ? "Show fewer" : `View all ${data.table.length.toLocaleString()} ${rowNoun}`}
                      </Link>
                    </Button>
                  )}
                </div>
              )}
            </ReportCard>

            {/* The list. */}
            <ReportCard className="flex scroll-mt-36 flex-col gap-1 px-6 py-5 sm:px-6 sm:py-5">
              {/* The heading, then the tab strip on its own row: it keeps its place from one tab to the next. */}
              <div id="items" className="mb-2 flex scroll-mt-36 flex-col gap-3">
                <div className="flex flex-col gap-1">
                  <h2 className={H2}>
                    {p.view === "scholars"
                      ? `${st.kind === "area" ? `Most active in ${areaLabel.get(st.area) ?? st.area}` : `Scholars${unitName ? ` in ${unitName}` : ""}`}${hasSel ? ` with ${stagesLabel(p.stages)} work` : ""}`
                      : p.view === "activities"
                        ? `Publications${hasSel ? ` in ${stagesLabel(p.stages)}` : ""}${unitName ? `, ${unitName}` : ""}`
                        : p.view === "grants"
                          ? `Grants${hasSel ? ` in ${stagesLabel(p.stages)}` : ""}${unitName ? `, ${unitName}` : ""}`
                          : `Clinical trials${hasSel ? ` in ${stagesLabel(p.stages)}` : ""}${unitName ? `, ${unitName}` : ""}`}
                  </h2>
                  <span className="text-muted-foreground text-[13px]">
                    {p.view === "scholars"
                      ? `First or senior author, at least ${MIN_SCHOLAR_ACTIVITIES} ${counted}, ${scholarOrder}. ${rangeLabel}.`
                      : p.view === "activities"
                        ? // The list below states its own range and order.
                          `Research articles with a WCM author in scope, ${yearsLabel}.`
                        : p.view === "grants"
                          ? `Newest first, active ${yearsLabel}, staged from the abstract. ${rangeLabel}.`
                          : `Newest first, active ${yearsLabel}, staged by trial phase. ${rangeLabel}.`}
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                  <Segmented
                    label="List"
                    items={[
                      { key: "scholars", label: "Scholars", href: href({ view: "scholars" }, "#items"), on: p.view === "scholars" },
                      { key: "activities", label: "Publications", href: href({ view: "activities" }, "#items"), on: p.view === "activities" },
                      { key: "grants", label: "Grants", href: href({ view: "grants" }, "#items"), on: p.view === "grants" },
                      { key: "trials", label: "Trials", href: href({ view: "trials" }, "#items"), on: p.view === "trials" },
                    ]}
                  />
                  <div className="flex flex-wrap items-center gap-4">
                  {p.view === "scholars" && (
                    <AutoSubmitForm action={`${basePath}#items`} className="group flex items-center gap-2 print:hidden" data-testid="portfolio-scholar-sort">
                      {[...new URLSearchParams(portfolioQueryString({ ...p, sort: "selected", page: 1 }))].map(([k, v], i) => (
                        <input key={`${k}-${i}`} type="hidden" name={k} value={v} />
                      ))}
                      <label htmlFor="portfolio-sort" className="text-muted-foreground text-[13px] whitespace-nowrap">
                        Sort by
                      </label>
                      <select id="portfolio-sort" name="sort" defaultValue={p.sort === "selected" && !hasSel ? "staged" : p.sort} className={SELECT}>
                        <optgroup label="Publications">
                          <option value="staged">Most staged publications</option>
                          <option value="selected" disabled={!hasSel}>
                            Most publications in the selected stages
                          </option>
                        </optgroup>
                        <optgroup label="Other activity, counted separately">
                          <option value="trials">Most clinical trials</option>
                          <option value="grants">Most grants</option>
                          {grantStaged ? (
                            <option value="sgrants">Most staged grants</option>
                          ) : (
                            <option value="" disabled>
                              Most staged grants (when grants have stages)
                            </option>
                          )}
                        </optgroup>
                        <optgroup label="Name">
                          <option value="name">Name</option>
                        </optgroup>
                      </select>
                      <button type="submit" className="border-foreground/40 rounded border px-2 py-1 text-[13px] group-data-[hydrated=true]:hidden">
                        Sort
                      </button>
                    </AutoSubmitForm>
                  )}
                  {(p.view === "scholars" || p.view === "activities") && (
                    <a href={searchHref} className={cn(LINK, "text-[13px] print:hidden")}>
                      Open in Scholars search
                    </a>
                  )}
                  </div>
                </div>
              </div>


              {p.view === "grants" ? (
                <ActivityList empty={`No grants${hasSel ? ` in ${stagesLabel(p.stages)}` : ""} were active in this scope, ${yearsLabel}.`} testId="portfolio-grants">
                  {data.grantList.rows.map((g) => (
                    <GrantItem key={g.key} g={g} staged={grantStaged} />
                  ))}
                </ActivityList>
              ) : p.view === "trials" ? (
                <ActivityList empty={`No clinical trials${hasSel ? ` in ${stagesLabel(p.stages)}` : ""} were active in this scope, ${yearsLabel}.`} testId="portfolio-trials">
                  {data.trialList.rows.map((t) => (
                    <TrialItem key={t.key} t={t} />
                  ))}
                </ActivityList>
              ) : p.view === "activities" ? (
                <ArticleCitationList
                  rows={articles.map((a) => ({
                    ...toCitationRow(a),
                    stage: a.stage,
                    stageConfidence: a.stageConfidence,
                    areas: (articleAreas.get(a.pmid) ?? []).map((x) => ({ ...x, href: href({ areas: [x.id] }, "#items"), picked: p.areas.includes(x.id) })),
                  }))}
                  rangeLabel={rangeLabel}
                  modal
                />
              ) : (
                <div data-testid="portfolio-scholars">
                  {!printScholars && (
                    <p className="text-muted-foreground hidden py-2 text-sm print:block">
                      The scholar list is left out of printouts over {SCHOLAR_EXPORT_CAP} scholars. Narrow the filters to include it.
                    </p>
                  )}
                  {data.scholars.rows.length === 0 ? (
                    <p className="text-muted-foreground border-apollo-border border-t py-4">
                      No scholars have {MIN_SCHOLAR_ACTIVITIES} or more first- or senior-author {counted} for this combination.
                    </p>
                  ) : (
                    <ul className={cn("m-0 list-none p-0", !printScholars && "print:hidden")}>
                      {data.scholars.rows.map((s) => (
                        <ScholarRow
                          key={s.cwid}
                          s={s}
                          hasSel={hasSel}
                          stages={p.stages}
                          portfolioHref={canOpen.has(s.cwid) ? personHref(s.cwid) : null}
                          itemsQs={(q) => portfolioQueryString({ ...p, cwid: s.cwid, page: 1, ...q })}
                          note={`First or senior author, ${yearsLabel}`}
                        />
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {pages > 1 && (
                <p className="text-muted-foreground hidden pt-2 text-xs print:block">
                  This printout holds page {p.page.toLocaleString()} of {pages.toLocaleString()} of the list.
                </p>
              )}
              {pages > 1 && (
                <nav aria-label="Pages" className="border-apollo-border flex flex-wrap items-center gap-x-4 gap-y-2 border-t pt-3.5 print:hidden">
                  <span className="text-muted-foreground grow text-[13px]">
                    Page {p.page.toLocaleString()} of {pages.toLocaleString()}
                  </span>
                  {p.page > 1 ? (
                    <Button asChild variant="outline" size="sm">
                      <Link href={href({ page: p.page - 1 }, "#items")}>Previous</Link>
                    </Button>
                  ) : (
                    <Button variant="outline" size="sm" disabled>
                      Previous
                    </Button>
                  )}
                  {p.page < pages ? (
                    <Button asChild variant="outline" size="sm">
                      <Link href={href({ page: p.page + 1 }, "#items")}>Next</Link>
                    </Button>
                  ) : (
                    <Button variant="outline" size="sm" disabled>
                      Next
                    </Button>
                  )}
                </nav>
              )}
            </ReportCard>

            {st.kind === "area" && data.page.overlap.length > 0 && (
              <ReportCard className="flex flex-wrap items-center gap-1.5 text-[13px]" data-testid="portfolio-area-overlap">
                <span className="text-muted-foreground mr-1">Publications here are often also in</span>
                {data.page.overlap.map((o) => (
                  <Link
                    key={o.id}
                    href={pageHref({ areas: [o.id] })}
                    title={`${o.share}% of this area's publications are also in ${o.label}. Open its page.`}
                    className="bg-apollo-surface-2 hover:border-apollo-slate hover:text-apollo-slate inline-flex min-h-7 items-center gap-1 rounded-full border border-transparent px-2.5"
                  >
                    {o.label} <b className="text-apollo-slate font-semibold tabular-nums">{o.share}%</b>
                  </Link>
                ))}
              </ReportCard>
            )}
          </div>
        </ReportLayout>
        </CountPanelProvider>
        </PublicationModalProvider>
      </div>
    ),
  };
}

type RefRowProps = {
  key: string;
  label: string;
  note: string | null;
  pubs: number;
  grants: number;
  trials: number;
  /** The stage counts of the series the table shows (`act`). */
  counts: StageCounts;
  /** Its T0 by part (the T0 split). */
  t0?: T0PartCounts;
  /** All of WCM on a unit or area page: muted, under the page's own row. */
  muted: boolean;
  listHref: (v: "activities" | "grants" | "trials") => string;
  /** The side-panel list behind a count: the row's scope, every stage. */
  itemsUrl: (kind: PortfolioItemKind) => string;
  yearsLabel: string;
};

/**
 * A pinned row above the unit table (spec J6, M): the page's own scope, then
 * all of WCM for comparison on a unit or area page. Tinted from a theme token
 * so its text stays legible in dark mode; not sorted with the rows below.
 * Its counts open the lists they count.
 */
function ReferenceRow({
  label,
  note,
  pubs,
  grants,
  trials,
  counts,
  t0,
  muted,
  listHref,
  itemsUrl,
  yearsLabel,
  stages,
  notch,
}: Omit<RefRowProps, "key"> & {
  stages: readonly TranslationalStage[];
  /** The page scope's combined share of a focused run (the rows' notches). */
  notch: number | undefined;
}) {
  const cov = stageAssignedShare(counts);
  const num = (n: number, v: "activities" | "grants" | "trials", one: string, noun: string, tail: string) => (
    <td className="px-2.5 py-2.5 text-right tabular-nums max-[860px]:inline max-[860px]:p-0">
      {n > 0 ? (
        <PanelCount
          n={n}
          className=""
          label={`${n.toLocaleString()} ${noun}, ${label}`}
          spec={{
            key: `ref-${muted ? "wcm" : "scope"}-${v}`,
            title: `${label}: ${noun}`,
            note: yearsLabel,
            kind: "items",
            n,
            noun: [one, noun],
            url: itemsUrl(v === "activities" ? "papers" : v),
            link: { href: listHref(v), label: `Open the ${noun} list` },
          }}
        />
      ) : (
        <span className="text-muted-foreground">–</span>
      )}
      <span className="min-[861px]:hidden">{tail}</span>
    </td>
  );
  return (
    <tr
      className={cn(
        "bg-apollo-page border-apollo-border border-t align-top max-[860px]:block max-[860px]:px-3 max-[860px]:py-2.5",
        muted ? "text-muted-foreground" : "font-semibold",
        !muted && "border-b-2",
      )}
      data-testid={`portfolio-ref-${muted ? "wcm" : "scope"}`}
    >
      <th scope="row" className="px-3 py-2.5 text-left break-words max-[860px]:block max-[860px]:p-0">
        <span className={cn("block", muted ? "font-medium" : "text-foreground")}>{label}</span>
        {note && <span className="text-muted-foreground block text-xs font-normal">{note}</span>}
      </th>
      {num(pubs, "activities", "publication", "publications", " publications · ")}
      {num(grants, "grants", "grant", "grants", " grants · ")}
      {num(trials, "trials", "clinical trial", "clinical trials", " trials")}
      <td className="px-2.5 py-2.5 max-[860px]:block max-[860px]:px-0 max-[860px]:pt-2 max-[860px]:pb-1">
        {stagedTotal(counts) > 0 ? (
          // The scope's own row carries its notch's share as its label; all of WCM is marked against it.
          <MixBar counts={counts} picked={stages} height={22} minLabel={10} notch={muted ? notch : undefined} t0={t0} />
        ) : (
          <span className="text-muted-foreground font-normal">None with a stage</span>
        )}
      </td>
      <td className="px-2.5 py-2.5 max-[860px]:block max-[860px]:p-0">
        <span className="block tabular-nums">
          {countsTotal(counts) > 0 ? pct(cov) : "–"}
          <span className="min-[861px]:hidden"> have a stage</span>
        </span>
        <span className="max-[860px]:hidden">
          <ThinBar share={cov} color={COVERAGE} />
        </span>
      </td>
    </tr>
  );
}

/** One recent publication in a scholar row: the title (opens the publication modal), year, PMID with its copy icon, stage. */
function WorkItem({ w }: { w: RecentWork }) {
  return (
    // The right column is the row's stage column, so a paper's stage sits under the scholar's stages.
    <li className="border-apollo-border grid grid-cols-[minmax(0,1fr)] gap-x-6 gap-y-1.5 border-t py-3 md:grid-cols-[minmax(0,1fr)_300px]">
      <div className="min-w-0">
        <PaperTitle pmid={w.pmid} title={w.title.trim().replace(/\.+$/, "")} className="text-sm leading-[1.4] font-medium" />
        <PaperAreas areas={w.areas ?? []} className="mt-1 block truncate has-[[aria-expanded=true]]:whitespace-normal" />
      </div>
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <StageTag stage={w.stage} />
          <span className="text-muted-foreground text-xs tabular-nums">{w.year}</span>
        </div>
        <span className="text-muted-foreground text-xs tabular-nums">
          PMID{" "}
          <a href={`https://pubmed.ncbi.nlm.nih.gov/${w.pmid}/`} target="_blank" rel="noopener noreferrer" className={LINK}>
            {w.pmid}
          </a>
          <CopyPmid pmid={w.pmid} />
        </span>
      </div>
    </li>
  );
}

/** The dashed "Gap" marker in a stage cell and the table's key. */
function GapTag() {
  return (
    <span className="text-muted-foreground rounded border border-dashed border-[#8a8178] px-[5px] text-[11px] leading-4 font-medium tracking-[0.05em] uppercase">
      Gap
    </span>
  );
}

/**
 * A compact scholar row (revision spec J7): headshot, name (opens the
 * portfolio), title and department, the counts line with the "Recent
 * publications" toggle; on the right the stage bar and the four stage counts. A stage's
 * segment or count opens the scholar's publications at that stage, where this
 * viewer may open the portfolio.
 */
function ScholarRow({
  s,
  hasSel,
  stages,
  portfolioHref,
  itemsQs,
  note,
}: {
  s: PortfolioData["scholars"]["rows"][number];
  hasSel: boolean;
  stages: readonly TranslationalStage[];
  /** The scholar's portfolio page; null when this viewer may not open it (nor their lists). */
  portfolioHref: string | null;
  /** The report's query string narrowed to this scholar, for their panel lists. */
  itemsQs: (q: Partial<PortfolioParams>) => string;
  /** The panel's subtitle: the scope the counts are in. */
  note: string;
}) {
  const ex = exactStagedShares(s.counts);
  const papersLabel = hasSel ? `${stagesLabel(stages)} publications` : "staged publications";
  const PUBS: [string, string] = ["publication", "publications"];
  /** The panel list behind one of this row's counts. */
  const spec = (key: string, title: string, n: number, noun: [string, string], url: string) =>
    ({ key: `scholar-${s.cwid}-${key}`, title: `${s.name}: ${title}`, who: { cwid: s.cwid, name: s.name }, note, kind: "items", n, noun, url, link: portfolioHref ? { href: portfolioHref, label: "Open their translational portfolio" } : null }) as const;
  const stageSpec = (k: TranslationalStage) =>
    spec(`stage-${k}`, `${code(k)} publications`, s.counts[k], PUBS, `${ITEMS_PATH}?${itemsQs({ stages: [k] })}&kind=papers`);
  const tip = (title: string, line: string) => <TipBody title={s.name} lines={[line]} action={title} />;
  const papersSpec = spec("papers", papersLabel, s.n, PUBS, `${ITEMS_PATH}?${itemsQs({})}&kind=papers&staged=1`);
  const hasWorks = s.works.length > 0;
  const papersText = `${s.n.toLocaleString()} ${papersLabel}`;
  // The publication count: with recent publications it opens them under the row
  // (their "View all" opens the full list); without, it opens the list itself.
  const papers = hasWorks ? (
    <RowWorksToggle>{papersText}</RowWorksToggle>
  ) : portfolioHref ? (
    <HoverTooltip text={`${s.name}: ${s.n} ${papersLabel}`} body={tip("Click for the list", `${papersText}, first or senior author`)}>
      <PanelCount n={s.n} unit={papersLabel} testId="portfolio-scholar-papers" spec={papersSpec} />
    </HoverTooltip>
  ) : (
    <span>
      <span className="font-semibold tabular-nums">{s.n.toLocaleString()}</span> {papersLabel}
    </span>
  );
  const line = (
    <>
      {papers}
      {/* Only where the count can open its list. */}
      {portfolioHref &&
        (
          [
            ["grants", s.grants, "grant", "grants"],
            ["trials", s.trials, "trial", "trials"],
          ] as const
        ).map(([k, n, one, many]) =>
          n > 0 ? (
            <HoverTooltip key={k} text={`${s.name}: ${n} ${n === 1 ? one : many}`} body={tip("Click for the list", `${n.toLocaleString()} ${n === 1 ? one : many}, counted apart from publications`)}>
              <PanelCount
                n={n}
                unit={n === 1 ? one : many}
                testId={`portfolio-scholar-${k}`}
                className="text-muted-foreground font-normal"
                spec={spec(k, k === "grants" ? "grants" : "clinical trials", n, [one, many], `${ITEMS_PATH}?${itemsQs({ stages: [] })}&kind=${k}`)}
              />
            </HoverTooltip>
          ) : null,
        )}
    </>
  );
  return (
    <li
      className="border-apollo-border grid grid-cols-[40px_minmax(0,1fr)] gap-x-3 gap-y-2 border-t py-4 md:grid-cols-[40px_minmax(0,1fr)_300px] md:gap-x-6 print:break-inside-avoid"
      data-testid="portfolio-scholar"
    >
      <RowWorks>
      <HeadshotAvatar cwid={s.cwid} preferredName={s.name} size="roster" />
      <div className="flex min-w-0 flex-col">
        {portfolioHref ? (
          <HoverTooltip text="Open translational portfolio" body={<TipBody title={s.name} action="Click to open their translational portfolio" />} triggerClassName="self-start">
            <Link href={portfolioHref} className={cn(LINK, "text-base font-medium")}>
              {s.name}
            </Link>
          </HoverTooltip>
        ) : (
          <span className="text-base font-medium">{s.name}</span>
        )}
        <span className="text-muted-foreground truncate text-[13px]" title={[s.title, s.department].filter(Boolean).join(" · ")}>
          {[s.title, s.department].filter(Boolean).join(" · ")}
        </span>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-sm">{line}</div>
      </div>
      <div className="col-span-2 flex min-w-0 flex-col gap-1.5 md:col-span-1 md:pt-1">
        <span
          role="img"
          aria-label={TRANSLATIONAL_STAGES.map((k) => `${code(k)} ${s.counts[k]}`).join(", ")}
          className="flex h-2 gap-[3px]"
        >
          {TRANSLATIONAL_STAGES.filter((k) => s.counts[k] > 0).map((k) => {
            const mark = stageMark(k, hasSel && !stages.includes(k));
            const tipLine = `${stageName(k)}: ${s.counts[k].toLocaleString()} of ${countsIn(s.counts, TRANSLATIONAL_STAGES).toLocaleString()} staged publications`;
            return portfolioHref ? (
              // The segment repeats the count below it: out of the tab order, hidden from readers.
              <HoverTooltip key={k} text={`${s.name}, ${tipLine}`} body={tip("Click for the list", tipLine)} triggerClassName="block h-full min-w-1" triggerStyle={{ flex: ex[k] }}>
                <PanelCount n={s.counts[k]} display="" spec={{ ...stageSpec(k), key: `${stageSpec(k).key}-bar` }} tabIndex={-1} aria-hidden className="block h-full w-full rounded" style={mark} />
              </HoverTooltip>
            ) : (
              <span key={k} className="block h-full min-w-1 rounded" style={{ flex: ex[k], ...mark }} />
            );
          })}
        </span>
        {/* One chip per stage, all four always shown, drawn as the drawer's stage tag
            (`StageTag`): the code on the stage's colour, the count on white. A zero
            stage is a muted outline, so rows line up. */}
        <span className="mt-1 flex flex-wrap gap-1.5">
          {TRANSLATIONAL_STAGES.map((k) => {
            const n = s.counts[k];
            const f = STAGE_FILL[k];
            const body =
              n > 0 ? (
                <span className="inline-flex items-stretch overflow-hidden rounded-full border text-xs leading-normal whitespace-nowrap" style={{ borderColor: stageTagEdge(k) }}>
                  <span className="px-2 py-px font-semibold" style={{ background: f.bg, color: f.ink }}>
                    {code(k)}
                  </span>
                  <span className="text-foreground bg-white px-2 py-px font-semibold tabular-nums group-hover:underline">{n.toLocaleString()}</span>
                </span>
              ) : (
                <span className="border-apollo-border-strong inline-flex gap-1.5 rounded-full border border-dashed bg-white px-2 py-px text-xs leading-normal whitespace-nowrap text-[#6f6a5e]">
                  <span>{code(k)}</span>
                  <span>–</span>
                </span>
              );
            return portfolioHref && n > 0 ? (
              <HoverTooltip key={k} text={`${s.name}: ${n} ${code(k)} publications`} body={tip("Click for the list", `${stageName(k)}: ${n.toLocaleString()} publications`)}>
                <PanelCount n={n} label={`${s.name}: ${n} ${code(k)} publications`} spec={stageSpec(k)} className="group rounded-full no-underline">
                  {body}
                </PanelCount>
              </HoverTooltip>
            ) : (
              <span key={k}>{body}</span>
            );
          })}
        </span>
      </div>
      {hasWorks && (
        <RowWorksPanel className="col-start-2 -col-end-1">
          {s.n > s.works.length && (
            <p className="text-muted-foreground m-0 pb-2 text-xs">
              Most recent {s.works.length} of {s.n.toLocaleString()}
            </p>
          )}
          <ul className="m-0 list-none p-0" data-testid="portfolio-scholar-recent">
            {s.works.map((w) => (
              <WorkItem key={w.pmid} w={w} />
            ))}
          </ul>
          {portfolioHref && (
            <div className="border-apollo-border border-t pt-3 pb-1 text-[13px]">
              <PanelCount n={s.n} testId="portfolio-scholar-papers" spec={papersSpec}>
                View all {papersText}
              </PanelCount>
            </div>
          )}
        </RowWorksPanel>
      )}
      </RowWorks>
    </li>
  );
}

function ActivityList({ empty, testId, children }: { empty: string; testId: string; children: React.ReactNode[] }) {
  return children.length === 0 ? (
    <p className="text-muted-foreground border-apollo-border border-t py-4" data-testid={testId}>
      {empty}
    </p>
  ) : (
    <ul className="m-0 list-none p-0" data-testid={testId}>
      {children}
    </ul>
  );
}

/** "Name (PI), Name (Co-PI)": each investigator once, their strongest role. */
function investigators(people: { cwid: string; role: string }[], names: Map<string, string>, showRole: boolean): string {
  const seen = new Map<string, string>();
  for (const x of people) if (!seen.has(x.cwid)) seen.set(x.cwid, x.role);
  return [...seen].map(([cwid, role]) => (showRole ? `${names.get(cwid) ?? cwid} (${role})` : (names.get(cwid) ?? cwid))).join(", ");
}

/** A grant's or trial's stage tag, or No stage. */
function ItemStage({ stage }: { stage: TranslationalStage | null }) {
  return <span>{stage ? <StageTag stage={stage} /> : <span className="text-muted-foreground text-xs">{NO_STAGE_LABEL}</span>}</span>;
}

/** `staged`: a grant in scope has a stage (spec L); until then no grant shows a stage, not "No stage" on every one. */
function GrantItem({ g, staged }: { g: PortfolioGrant & { names: Map<string, string> }; staged: boolean }) {
  return (
    <li className="border-apollo-border flex flex-col gap-1 border-t py-3.5 print:break-inside-avoid" data-testid="portfolio-grant">
      <span className="text-[13px] leading-[1.45] font-medium">{g.title}</span>
      <span className="text-muted-foreground flex flex-wrap gap-x-2 text-xs">
        <span>{g.funder}</span>
        {g.awardNumber && <span className="tabular-nums">· {g.awardNumber}</span>}
        <span className="tabular-nums">
          · {g.start.slice(0, 4)}–{g.end.slice(0, 4)}
        </span>
      </span>
      <span className="text-xs">{investigators(g.people, g.names, true)}</span>
      {staged && <ItemStage stage={g.stage} />}
      {(g.part || g.therapy) && (
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <SubstageTags part={g.part} therapy={g.therapy} />
        </span>
      )}
    </li>
  );
}

function TrialItem({ t }: { t: PortfolioTrial & { names: Map<string, string> } }) {
  return (
    <li className="border-apollo-border flex flex-col gap-1 border-t py-3.5 print:break-inside-avoid" data-testid="portfolio-trial">
      <span className="text-[13px] leading-[1.45] font-medium">{t.title}</span>
      <span className="text-muted-foreground flex flex-wrap gap-x-2 text-xs">
        {t.nct ? (
          <a href={`https://clinicaltrials.gov/study/${t.nct}`} target="_blank" rel="noopener noreferrer" className={LINK}>
            {t.nct}
          </a>
        ) : (
          <span>Protocol {t.protocolNumber}</span>
        )}
        {t.trialPhase && <span>· {t.trialPhase}</span>}
        {t.status && <span>· {t.status.charAt(0) + t.status.slice(1).toLowerCase()}</span>}
        <span className="tabular-nums">
          · {t.startYear}–{t.endYear ?? ""}
        </span>
      </span>
      <span className="text-xs">Principal investigator: {investigators(t.people, t.names, false)}</span>
      <ItemStage stage={t.stage} />
    </li>
  );
}
