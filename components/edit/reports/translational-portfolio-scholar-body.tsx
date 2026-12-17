/**
 * Report 26 for one scholar: the page body of
 * `/edit/scholar/[cwid]/translational-portfolio`. Mockup: the Design canvas
 * "Translational portfolio" (Person artboard; sample data only), revised by
 * the report 26 revision spec (K1, K2, K4 to K7, 2026-11-29). Built: the
 * header, the scope line and "About this page" (the definitions, once), the
 * stage key with counts and a strip of every paper (the page's one stage
 * control: it fades the other stages in the year squares and areas and filters
 * the paper list), Publications by year (a row per year, a square per paper),
 * Publications, By research area (the top 5, the rest folded), Funding and
 * clinical trials (two folded summaries), the rail and the Download. Not yet: From discovery to
 * trial and Flag stage (plan PR 7), and Clinical uptake (report 27's
 * per-scholar block counts every stage and year, not this page's T0 and T1 in
 * scope).
 *
 * Counts only, never a percentage, a rank or another person. Every count opens
 * the list it counts: the stage key filters the paper list (repeated `stage`,
 * `none` included), an area's count narrows the page to that area, a year's to
 * that year; narrowing keeps the stage selection.
 *
 * Server-rendered: every selection is a link or the rail's GET form, so it
 * lives in the URL. Printing (the Download's PDF) hides the rail and the
 * controls and keeps the stage colours. Loaders and params:
 * `lib/edit/translational-portfolio-scholar.ts`.
 */
import Link from "next/link";

import { AutoSubmitForm } from "@/components/edit/auto-submit-form";
import { CountPanelProvider, PanelCount, PaperTitle, type PanelSpec } from "@/components/edit/bibliometrics-count-panel";
import { FiltersSheet } from "@/components/edit/filters-sheet";
import { SELECT } from "@/components/edit/reports/citation-report-parts";
import { CopyPmid } from "@/components/edit/reports/policy-citations-client";
import { RowCitations, type RowChip } from "@/components/edit/reports/downstream-reach-client";
import { RailChecklist } from "@/components/edit/reports/rail-checklist";
import {
  FilterChips,
  RailSection,
  ReportCard,
  ReportLayout,
  ReportRail,
} from "@/components/edit/reports/report-ui";
import {
  AboutDisclosure,
  NoStageTag,
  stageMark,
  StageDefinitions,
  StageKey,
  StageSwatch,
  StageTag,
  stageTagEdge,
  STAGE_FILL,
  SubstageTags,
  t0PartMark,
  selectionLabel,
  stageName,
  TipBody,
  PaperAreas,
} from "@/components/edit/reports/translational-portfolio-parts";
import {
  KeepScroll,
  PortfolioDownloadMenu,
  ScrollToHash,
} from "@/components/edit/reports/translational-portfolio-client";
import { AreaTerm, PaperSquareButton } from "@/components/edit/reports/translational-portfolio-scholar-client";
import { pubTitleAccessibleName } from "@/components/publication/pub-html";
import { PublicationModalProvider } from "@/components/publication/publication-modal";
import { HeadshotAvatar } from "@/components/scholar/headshot-avatar";
import { Button } from "@/components/ui/button";
import { SUMMARY_NO_MARKER } from "@/components/ui/caret";
import { HoverTooltip } from "@/components/ui/hover-tooltip";
import { TOPIC_ACTIVITY_SCORE_FLOOR } from "@/lib/api/topic-activity";
import { NO_STAGE_LABEL } from "@/lib/edit/article-count-report";
import { loadPortfolioReachTile } from "@/lib/edit/downstream-reach-entry";
import { canSeeT0Substage, T0_SUBSTAGE_DEFINITIONS, T0_SUBSTAGE_LABELS, T0_SUBSTAGES, type T0Part } from "@/lib/edit/t0-substage";
import { REACH_TYPE_ORDER, reachPhrase, reachTypeCount } from "@/lib/edit/downstream-reach-report";
import { COUNTING_RULE, defaultYears, grantItemRow, parsePortfolioParams, trialItemRow } from "@/lib/edit/translational-portfolio-report";
import {
  ACTIVITY_AREA_RULE,
  GRANT_RULE,
  TRIAL_RULE,
  type PortfolioGrant,
  type PortfolioTrial,
} from "@/lib/edit/translational-portfolio-activities";
import {
  AUTHORSHIP_RULE_ALL,
  AUTHORSHIP_RULE_DEFAULT,
  filterByPart,
  filterByStage,
  loadScholarPortfolio,
  MIN_SCHOLAR_AREA_PAPERS,
  papersByYear,
  parseScholarPortfolioParams,
  rolesOf,
  SCHOLAR_PAGE_SIZE,
  scholarPortfolioPath,
  scholarPortfolioQueryString,
  scholarPortfolioScopeItems,
  stageCountsOf,
  t0PartCountsOf,
  type AuthorRole,
  type PortfolioScholarHead,
  type ScholarPaper,
  type ScholarPortfolioParams,
  WAFFLE_MAX_PER_YEAR,
} from "@/lib/edit/translational-portfolio-scholar";
import { methodologyHref } from "@/lib/methodology-anchors";
import { profilePath } from "@/lib/profile-url";
import {
  countsTotal,
  GRANT_STAGE_RULE,
  STAGE_BUCKETS,
  TRIAL_STAGE_RULE,
  type StageBucket,
  type StageCounts,
  type TranslationalStage,
} from "@/lib/translational-stage";
import { cn } from "@/lib/utils";

const H2 = "text-xl font-semibold";
const EYEBROW = "text-muted-foreground text-xs font-medium tracking-[0.05em] uppercase";
const LINK = "text-apollo-slate hover:underline";
const SQUARE = 14;
/** Research areas shown before "Show N more areas" (spec K6). */
const AREAS_SHOWN = 5;

const code = (k: StageBucket) => (k === "none" ? NO_STAGE_LABEL : k.replace("-", "–"));
const ROLE_LABEL: Record<AuthorRole, string> = {
  First: "First author",
  Senior: "Senior author",
  Middle: "Middle author",
};

/** `searchParams` as Next hands them → URLSearchParams. */
export function toSearchParams(sp: Record<string, string | string[] | undefined>): URLSearchParams {
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    for (const x of Array.isArray(v) ? v : v === undefined ? [] : [v]) out.append(k, x);
  }
  return out;
}

export const scholarPortfolioXlsxHref = (cwid: string, p: ScholarPortfolioParams) =>
  `/api/edit/reports/translational-portfolio-scholar?${new URLSearchParams([
    ["cwid", cwid],
    // The link back (`r`) is no part of the download.
    ...[...new URLSearchParams(scholarPortfolioQueryString({ ...p, page: 1 }))].filter(([k]) => k !== "r"),
  ])}`;

/** The page's header: back link, headshot, the name as the h1, title ·
 *  department, CWID, Open profile, and the Download menu. */
export function ScholarPortfolioHeader({
  scholar,
  params,
  back,
}: {
  scholar: PortfolioScholarHead;
  params: ScholarPortfolioParams;
  back: { href: string; label: string };
}) {
  return (
    <div className="flex flex-col gap-4">
      <Link
        href={back.href}
        className={cn(LINK, "self-start text-sm print:hidden")}
        data-testid="portfolio-back"
      >
        &larr; Back to {back.label}
      </Link>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 gap-4">
          <HeadshotAvatar cwid={scholar.cwid} preferredName={scholar.preferredName} size="lg" />
          <div className="flex min-w-0 flex-col gap-1.5">
            <span className={EYEBROW}>Translational portfolio</span>
            <h1 className="text-[30px] leading-[1.2] font-semibold tracking-[-0.025em]">
              {scholar.name}
            </h1>
            {(scholar.title || scholar.department) && (
              <span className="text-muted-foreground text-sm">
                {[scholar.title, scholar.department].filter(Boolean).join(" · ")}
              </span>
            )}
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
              <span className="font-mono" data-testid="portfolio-cwid">
                {scholar.cwid}
              </span>
              {scholar.slug && (
                <a
                  href={profilePath(scholar.slug)}
                  className={cn(LINK, "font-medium print:hidden")}
                >
                  Open profile
                </a>
              )}
            </span>
          </div>
        </div>
        <div className="print:hidden">
          <PortfolioDownloadMenu
            xlsxHref={scholarPortfolioXlsxHref(scholar.cwid, params)}
            xlsxNote="This scholar's publications in the current filters, one row each, with the criteria"
          />
        </div>
      </div>
    </div>
  );
}

/** One square per paper, coloured by stage (No stage outlined); `faded` when
 *  the stage key has other stages selected. */
function Square({ k, faded = false, part }: { k: StageBucket; faded?: boolean; part?: T0Part | null }) {
  const mark = k === "T0" && part === "animal" ? t0PartMark("animal", faded) : stageMark(k, faded);
  return <span className="block shrink-0 rounded-[3px]" style={{ width: SQUARE, height: SQUARE, ...mark }} />;
}

const ariaCounts = (c: StageCounts) => STAGE_BUCKETS.map((k) => `${code(k)} ${c[k]}`).join(", ");

export async function ScholarPortfolioBody({
  scholar,
  searchParams,
  session,
}: {
  scholar: PortfolioScholarHead;
  searchParams: Record<string, string | string[] | undefined>;
  /** For the reach line (spec K3): report 27's own gate. */
  session: Parameters<typeof loadPortfolioReachTile>[1];
}) {
  const p = parseScholarPortfolioParams(toSearchParams(searchParams));
  /** T0 in two parts (INTERNAL ONLY): the flag on and a WCM sign-in. */
  const split = canSeeT0Substage(session);
  const [data, reach] = await Promise.all([
    loadScholarPortfolio(scholar.cwid, p, split),
    // ponytail: first or senior author only (report 27's person filter); with
    // every author position on, the line would count fewer papers than the page.
    p.middle
      ? null
      : loadPortfolioReachTile(
          { ...parsePortfolioParams(new URLSearchParams()), cwid: scholar.cwid, from: p.from, to: p.to, areas: p.areas },
          session,
        ).catch((err: unknown) => {
          console.error("[translational-portfolio] reach line failed", err);
          return null;
        }),
  ]);
  const base = scholarPortfolioPath(scholar.cwid);
  const href = (q: Partial<ScholarPortfolioParams>, hash = "") =>
    `${base}?${scholarPortfolioQueryString({ ...p, page: 1, ...q })}${hash}`;

  const counts = stageCountsOf(data.papers);
  /** Spec L's switch for this page: one of the scholar's awards has a stage. */
  const grantsStaged = data.grants.some((g) => g.stage !== null);
  const total = countsTotal(counts);
  const yearsLabel = p.from === p.to ? String(p.from) : `${p.from} to ${p.to}`;
  const authorship = p.middle ? "Any author position" : "First or senior author";
  const byYear = papersByYear(data.papers, p.from, p.to);
  const thisYear = new Date().getUTCFullYear();
  /** A year's papers in stage order, T0 first and no stage last. */
  const papersIn = (y: number) =>
    data.papers.filter((x) => x.year === y).sort((a, b) => STAGE_BUCKETS.indexOf(a.stage ?? "none") - STAGE_BUCKETS.indexOf(b.stage ?? "none"));

  const part = split ? (p.part ?? null) : null;
  const listed = filterByPart(filterByStage(data.papers, p.stages), part);
  const t0Parts = split ? t0PartCountsOf(data.papers) : null;
  /** A stage the key's selection leaves out: its squares and segments fade. */
  const dim = (k: StageBucket) => p.stages.length > 0 && !p.stages.includes(k);
  const areaRow = (a: (typeof data.areas)[number]) => (
    <div
      key={a.id}
      className="border-apollo-border grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 border-t py-3 md:grid-cols-[minmax(180px,260px)_48px_minmax(0,1fr)]"
      data-testid="scholar-portfolio-area"
    >
      <span className="min-w-0">
        <AreaTerm
          label={a.label}
          description={a.description}
          count={a.n}
          countNote={`of these papers score ${TOPIC_ACTIVITY_SCORE_FLOOR} or higher in this area.`}
          href={`/topics/${encodeURIComponent(a.id)}`}
          filterHref={href({ areas: [a.id] }, "#p-pubs")}
        />
      </span>
      <Link
        href={href({ areas: [a.id] }, "#p-pubs")}
        aria-label={`${a.n} papers in ${a.label}. Show only this area.`}
        className={cn(LINK, "text-right text-sm font-medium tabular-nums")}
      >
        {a.n}
      </Link>
      <span className="col-span-2 flex min-w-0 flex-wrap gap-[3px] md:col-span-1">
        {a.n <= WAFFLE_MAX_PER_YEAR ? (
          // One link and tooltip per stage's run of squares (they stand for a count).
          STAGE_BUCKETS.filter((k) => a.counts[k] > 0).map((k) => (
            <HoverTooltip
              key={k}
              text={`${a.label}: ${a.counts[k]} of ${a.n} papers at ${stageName(k)}`}
              body={<TipBody title={a.label} lines={[`${stageName(k)}: ${a.counts[k]} of ${a.n} papers`]} action="Click to focus the stage" />}
              triggerClassName="max-w-full"
            >
              <Link
                href={href({ stages: [k] }, "#p-areas")}
                aria-label={`${a.label}: ${a.counts[k]} ${code(k)} papers. Focus ${code(k)}.`}
                className="flex max-w-full flex-wrap gap-[3px] rounded-[3px]"
                data-testid="area-stage-run"
              >
                {Array.from({ length: a.counts[k] }, (_, i) => (
                  <Square key={i} k={k} faded={dim(k)} />
                ))}
              </Link>
            </HoverTooltip>
          ))
        ) : (
          <span role="img" aria-label={ariaCounts(a.counts)} className="flex h-3.5 w-full gap-0.5 overflow-hidden rounded-[3px]">
            {STAGE_BUCKETS.filter((k) => a.counts[k] > 0).map((k) => (
              <span
                key={k}
                style={{ flexGrow: a.counts[k], ...stageMark(k, dim(k)) }}
              />
            ))}
          </span>
        )}
      </span>
    </div>
  );
  const pages = Math.max(1, Math.ceil(listed.length / SCHOLAR_PAGE_SIZE));
  const page = Math.min(p.page, pages);
  const shown = listed.slice((page - 1) * SCHOLAR_PAGE_SIZE, page * SCHOLAR_PAGE_SIZE);
  const fromN = listed.length === 0 ? 0 : (page - 1) * SCHOLAR_PAGE_SIZE + 1;
  const toN = Math.min(listed.length, page * SCHOLAR_PAGE_SIZE);

  // The rail.
  const defaults = defaultYears();
  const isDefault =
    p.from === defaults.from &&
    p.to === defaults.to &&
    p.areas.length === 0 &&
    !p.middle &&
    p.stages.length === 0;
  const areaLabel = new Map(data.areaChoices.map((a) => [a.id, a.label]));
  const years = Array.from({ length: 40 }, (_, i) => new Date().getUTCFullYear() - i);
  const rail = (
    <ReportRail
      resetHref={
        isDefault
          ? null
          : href({ from: defaults.from, to: defaults.to, areas: [], middle: false, stages: [] })
      }
      resetLabel="Clear all"
      help="Filters apply automatically."
      className="print:hidden"
      testId="scholar-portfolio-rail"
    >
      <AutoSubmitForm action={base} className="group" data-testid="scholar-portfolio-filters">
        {/* The report's state, for the link back; and the list's stage. */}
        <input type="hidden" name="r" value={p.back} />
        {p.stages.map((k) => (
          <input key={k} type="hidden" name="stage" value={k} />
        ))}
        <RailSection
          label="Publication year"
          summary={`${yearsLabel} · Calendar`}
          defaultOpen
          testId="scholar-portfolio-rail-years"
        >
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
        </RailSection>
        <RailSection
          label="Research area"
          summary={
            p.areas.length === 0
              ? "All of their areas"
              : p.areas.length <= 2
                ? p.areas.map((a) => areaLabel.get(a) ?? a).join(", ")
                : `${p.areas.length} selected`
          }
          defaultOpen
          testId="scholar-portfolio-rail-area"
        >
          {data.areaChoices.length === 0 ? (
            <p className="text-muted-foreground text-xs">
              No research area has {MIN_SCHOLAR_AREA_PAPERS} or more of these papers.
            </p>
          ) : (
            <RailChecklist
              name="area"
              roomy
              options={data.areaChoices.map((a) => ({ value: a.id, label: a.label, count: a.n }))}
              selected={p.areas}
              searchPlaceholder="Search research areas…"
              collapseAfter={6}
            />
          )}
          <p className="text-muted-foreground text-xs">
            Areas with at least {MIN_SCHOLAR_AREA_PAPERS} papers. None checked = all. A paper can
            sit in more than one.
          </p>
        </RailSection>
        <RailSection
          label="Authorship"
          summary={authorship}
          defaultOpen
          testId="scholar-portfolio-rail-authorship"
        >
          <label className="flex cursor-pointer items-center justify-between gap-3 text-sm">
            Include middle-author papers
            <input
              type="checkbox"
              name="authorship"
              value="all"
              defaultChecked={p.middle}
              className="accent-apollo-maroon size-4"
              data-testid="scholar-portfolio-middle"
            />
          </label>
        </RailSection>
        {/* No-JS fallback; hidden once hydrated. */}
        <div className="px-[18px] pb-4 group-data-[hydrated=true]:hidden">
          <button
            type="submit"
            className="border-foreground/40 hover:bg-apollo-surface-2 rounded border px-3 py-1.5 text-sm"
          >
            Apply
          </button>
        </div>
      </AutoSubmitForm>
      <nav
        aria-label="On this page"
        className="border-apollo-rail-border bg-apollo-rail sticky bottom-0 flex flex-wrap items-center gap-x-0.5 gap-y-0 rounded-b-[var(--apollo-radius-card)] border-t px-3 py-2"
      >
        <span className={cn(EYEBROW, "mx-2 basis-full tracking-[0.08em]")}>On this page</span>
        {[
          ["#p-summary", "Stages"],
          ["#p-time", "By year"],
          ["#p-pubs", "Publications"],
          ["#p-areas", "By area"],
          ["#funding", "Funding and trials"],
        ].map(([to, label]) => (
          <a
            key={to}
            href={to}
            className="hover:bg-apollo-rail-hover text-apollo-ink-2 rounded-md px-2 py-1 text-[13px] whitespace-nowrap"
          >
            {label}
          </a>
        ))}
      </nav>
    </ReportRail>
  );

  const activeFilters =
    (p.from !== defaults.from || p.to !== defaults.to ? 1 : 0) +
    p.areas.length +
    (p.middle ? 1 : 0);

  return (
    <div data-testid="scholar-portfolio">
      <ScrollToHash />
      <PublicationModalProvider>
      <CountPanelProvider query={scholarPortfolioQueryString(p)} articles={{}}>
      <KeepScroll />
      <ReportLayout rail={rail}>
        <div className="flex min-w-0 flex-col gap-6">
          <div className="lg:hidden print:hidden">
            <FiltersSheet activeCount={activeFilters} testId="scholar-portfolio-filters-sheet">
              {rail}
            </FiltersSheet>
          </div>

          {/* The page's one About (spec K1). */}
          <div className="-mt-2 flex flex-col">
            <AboutDisclosure
              summary="About this page"
              testId="scholar-portfolio-about"
              entries={[
                [
                  "What it is",
                  "Where one person's work sits between basic research and population health. Not a measure of quality or productivity, and not for comparing people: there are no rankings or percentiles here on purpose.",
                ],
                ["Stage definitions", <StageDefinitions key="defs" />],
                [
                  "Stages",
                  <>
                    Assigned by ReCiterAI from each abstract or summary; nobody reviews them by hand, and corrections are made in
                    ReCiter, not here. With a few dozen papers one misassigned stage changes the picture, so counts are shown, not
                    percentages.{" "}
                    <a href={methodologyHref("translationalStage")} className={cn(LINK, "print:hidden")}>
                      How stages are defined
                    </a>
                  </>,
                ],
                ["Counting", `${p.middle ? AUTHORSHIP_RULE_ALL : AUTHORSHIP_RULE_DEFAULT} ${COUNTING_RULE} A paper can sit in more than one research area.`],
                ["Grants and trials", `${GRANT_RULE} ${GRANT_STAGE_RULE} ${TRIAL_RULE} ${TRIAL_STAGE_RULE} ${ACTIVITY_AREA_RULE}`],
              ]}
            />
          </div>

          {/* The filters, directly above the stage key's counts. */}
          <FilterChips
            chips={scholarPortfolioScopeItems(p, (a) => areaLabel.get(a) ?? data.areaLabels[a] ?? a, href)}
            testId="scholar-portfolio-scope-line"
          />

          {/* The stage key with counts and a strip of every paper (spec K2). */}
          {/* `contents`: the key sticks within the page column, not this section. */}
          <section id="p-summary" aria-label="Stages" className="contents" data-testid="scholar-portfolio-summary">
            <StageKey
              selected={p.stages}
              withNone
              counts={counts}
              action={base}
              qsFor={(next) => scholarPortfolioQueryString({ ...p, stages: next, page: 1 })}
              testId="scholar-portfolio-stage-key"
            />
            {total > 0 && (
              <span
                role="img"
                aria-label={`${total} publications: ${ariaCounts(counts)}`}
                className="-mt-4 flex h-2.5 gap-px overflow-hidden rounded-[3px]"
                data-testid="scholar-portfolio-strip"
              >
                {STAGE_BUCKETS.filter((k) => counts[k] > 0).flatMap((k) =>
                  k === "T0" && t0Parts
                    ? T0_SUBSTAGES.filter((q) => t0Parts[q] > 0).map((q) => (
                        <span key={`T0-${q}`} style={{ flexGrow: t0Parts[q], ...t0PartMark(q, dim(k)) }} data-part={q} />
                      ))
                    : [<span key={k} style={{ flexGrow: counts[k], ...stageMark(k, dim(k)) }} />],
                )}
              </span>
            )}
            {/* T0's two parts (staff only), each opening its list: the code on T0's
                colour, the count on white; Animal models leads with a hatched block. */}
            {t0Parts && counts.T0 > 0 && (
              <span className="-mt-3 flex flex-wrap gap-1.5" data-testid="scholar-portfolio-t0-parts">
                {T0_SUBSTAGES.map((q) => {
                  const n = t0Parts[q];
                  const name = `T0 · ${T0_SUBSTAGE_LABELS[q]}`;
                  return (
                    <HoverTooltip
                      key={q}
                      wide
                      text={`${name}: ${n} papers`}
                      body={<TipBody title={name} lines={[`${n.toLocaleString()} ${n === 1 ? "paper" : "papers"}`, T0_SUBSTAGE_DEFINITIONS[q]]} action={n > 0 ? "Click for the list" : undefined} />}
                    >
                      <Link
                        href={href({ stages: ["T0"], part: q }, "#p-pubs")}
                        aria-label={`${name}: ${n} papers. Show only these.`}
                        aria-current={part === q ? "true" : undefined}
                        className="group inline-flex items-stretch overflow-hidden rounded-full border text-xs leading-normal whitespace-nowrap"
                        style={{ borderColor: stageTagEdge("T0") }}
                        data-testid={`scholar-portfolio-t0-part-${q}`}
                      >
                        {q === "animal" && <span aria-hidden className="w-3" style={{ ...t0PartMark("animal"), borderRight: `1px solid ${stageTagEdge("T0")}` }} />}
                        <span className="px-2 py-px font-semibold" style={{ background: STAGE_FILL.T0.bg, color: STAGE_FILL.T0.ink }}>
                          T0
                        </span>
                        <span className="text-apollo-ink-2 bg-white px-2 py-px">{T0_SUBSTAGE_LABELS[q]}</span>
                        <span className="text-foreground bg-white pr-2 py-px font-semibold tabular-nums group-hover:underline">{n.toLocaleString()}</span>
                      </Link>
                    </HoverTooltip>
                  );
                })}
              </span>
            )}
          </section>

          {/* The reach line (spec K3), counted by report 27: did the early work go anywhere? */}
          {reach && reach.total > 0 && (
            <p className="text-muted-foreground -mt-2 text-sm" data-testid="scholar-portfolio-reach">
              T0 and T1 papers cited by {reachPhrase(REACH_TYPE_ORDER)}:{" "}
              <HoverTooltip
                wide
                text={`${reach.cited} of ${reach.total} T0 and T1 papers cited downstream`}
                body={
                  <TipBody
                    title="T0 and T1 cited downstream"
                    lines={[
                      `${reach.cited.toLocaleString()} of ${reach.total.toLocaleString()} T0 and T1 papers, first or senior author, ${yearsLabel}.`,
                      "Counted as in the Downstream reach report; citing work by a paper's own authors is not counted.",
                    ]}
                    action="Click for the papers with their citing documents"
                  />
                }
              >
                <Link href={reach.citedHref} className={cn(LINK, "text-foreground font-semibold tabular-nums")} data-testid="scholar-portfolio-reach-cited">
                  {reach.cited.toLocaleString()}
                </Link>
              </HoverTooltip>{" "}
              of{" "}
              <Link href={reach.totalHref} aria-label={`${reach.total.toLocaleString()} T0 and T1 papers, in the Downstream reach report`} className={cn(LINK, "tabular-nums")} data-testid="scholar-portfolio-reach-total">
                {reach.total.toLocaleString()}
              </Link>
              <span aria-hidden> · </span>
              <Link href={reach.openHref} className={LINK} data-testid="scholar-portfolio-reach-open">
                Open in the Downstream reach report
              </Link>
            </p>
          )}

          {/* Publications by year (spec K4): one row per year, oldest first, one square per paper. */}
          <section
            id="p-time"
            aria-labelledby="p-time-h"
            className="bg-apollo-surface border-apollo-border flex min-w-0 scroll-mt-36 flex-col gap-3 rounded-xl border px-6 py-5 print:break-inside-avoid"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex flex-col gap-1">
                <h2 id="p-time-h" className={H2}>
                  Publications by year
                </h2>
                <span className="text-muted-foreground text-[13px]">
                  One square per publication, so small numbers stay honest. Select a year to narrow the page to it.
                </span>
              </div>
              <span aria-hidden className="flex flex-wrap gap-x-3.5 gap-y-1.5 text-[13px]">
                {STAGE_BUCKETS.map((k) => (
                  <span key={k} className="inline-flex items-center gap-1.5">
                    <Square k={k} />
                    <span className="font-medium">{code(k)}</span>
                  </span>
                ))}
              </span>
            </div>
            <div className="flex flex-col" data-testid="scholar-portfolio-years">
              {byYear.map((r) => {
                const n = countsTotal(r.counts);
                const on = p.from === r.year && p.to === r.year;
                return (
                  <div
                    key={r.year}
                    className="border-apollo-border grid grid-cols-[112px_minmax(0,1fr)] items-start gap-3 border-t py-1.5 first:border-t-0"
                    data-testid="year-row"
                  >
                    {/* ponytail: clearing returns to the default years, not the window the page opened with. */}
                    <Link
                      href={on ? href({ from: defaults.from, to: defaults.to }) : href({ from: r.year, to: r.year })}
                      aria-label={on ? `${r.year}: ${n} publications. Show every year again.` : `${r.year}: ${n} publications. Narrow the page to ${r.year}.`}
                      aria-current={on || undefined}
                      className="hover:bg-apollo-surface-2 flex items-baseline justify-between gap-2 rounded px-1 text-xs tabular-nums"
                      data-testid="year-label"
                    >
                      <span className={on ? "text-foreground font-semibold" : "text-muted-foreground"}>
                        {r.year}
                        {r.year === thisYear && " to date"}
                      </span>
                      <span className="font-medium">{n}</span>
                    </Link>
                    <span className="flex min-w-0 flex-wrap gap-[3px] pt-px" data-testid="year-squares">
                      {papersIn(r.year).map((w) => (
                        <PaperSquare key={w.pmid} w={w} faded={dim(w.stage ?? "none")} />
                      ))}
                    </span>
                  </div>
                );
              })}
            </div>
            {/* The chart's numbers, for screen readers. */}
            <table className="sr-only" data-testid="scholar-portfolio-years-table">
              <caption>Publications by year and stage, {authorship.toLowerCase()}</caption>
              <thead>
                <tr>
                  <th scope="col">Year</th>
                  {STAGE_BUCKETS.map((k) => (
                    <th key={k} scope="col">
                      {code(k)}
                    </th>
                  ))}
                  <th scope="col">Total</th>
                </tr>
              </thead>
              <tbody>
                {byYear.map((r) => (
                  <tr key={r.year}>
                    <th scope="row">{r.year}</th>
                    {STAGE_BUCKETS.map((k) => (
                      <td key={k}>{r.counts[k]}</td>
                    ))}
                    <td>{countsTotal(r.counts)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {/* Publications (spec K5): above research areas and funding. */}
          <ReportCard className="flex scroll-mt-36 flex-col gap-1 px-6 py-5 sm:px-6 sm:py-5">
            <div id="p-pubs" className="mb-2 flex scroll-mt-36 flex-wrap items-baseline justify-between gap-2">
              <div className="flex flex-col gap-1">
                <h2 className={H2}>Publications</h2>
                <span className="text-muted-foreground text-[13px]" data-testid="scholar-portfolio-range">
                  Newest first.{" "}
                  {p.stages.length > 0 && `${listed.length.toLocaleString()} of ${total.toLocaleString()} with the current focus (${selectionLabel(p.stages)}${part ? ` · ${T0_SUBSTAGE_LABELS[part]}` : ""}). `}
                  {listed.length === 0
                    ? "No publications match."
                    : `${fromN.toLocaleString()} to ${toN.toLocaleString()} of ${listed.length.toLocaleString()}.`}
                </span>
              </div>
            </div>
            {shown.length === 0 ? (
              <p className="text-muted-foreground border-apollo-border border-t py-4 text-sm">No publications for this combination.</p>
            ) : (
              <ul className="m-0 list-none p-0" data-testid="scholar-portfolio-papers">
                {shown.map((w) => (
                  <PaperRow
                    key={w.pmid}
                    w={w}
                    areas={w.areas
                      .map((id) => ({ id, label: data.areaLabels[id] ?? id, href: href({ areas: [id] }, "#p-pubs"), picked: p.areas.includes(id) }))
}
                    focusHref={(k) => href({ stages: [k] }, "#p-pubs")}
                    endpoint={`${BIBLIOMETRICS_PATH}?${new URLSearchParams({ cwid: scholar.cwid, part: "paper-docs", pmid: w.pmid })}`}
                  />
                ))}
              </ul>
            )}
            {pages > 1 && (
              <>
                <p className="text-muted-foreground hidden pt-2 text-xs print:block">
                  This printout holds page {page.toLocaleString()} of {pages.toLocaleString()} of the list.
                </p>
                <nav aria-label="Pages" className="border-apollo-border flex flex-wrap items-center gap-x-4 gap-y-2 border-t pt-3.5 print:hidden">
                  <span className="text-muted-foreground grow text-[13px]">
                    Page {page.toLocaleString()} of {pages.toLocaleString()}
                  </span>
                  {page > 1 ? (
                    <Button asChild variant="outline" size="sm">
                      <Link href={href({ page: page - 1 }, "#p-pubs")}>Previous</Link>
                    </Button>
                  ) : (
                    <Button variant="outline" size="sm" disabled>
                      Previous
                    </Button>
                  )}
                  {page < pages ? (
                    <Button asChild variant="outline" size="sm">
                      <Link href={href({ page: page + 1 }, "#p-pubs")}>Next</Link>
                    </Button>
                  ) : (
                    <Button variant="outline" size="sm" disabled>
                      Next
                    </Button>
                  )}
                </nav>
              </>
            )}
          </ReportCard>

          {/* By research area (spec K6): the top AREAS_SHOWN, the rest folded. */}
          <section
            id="p-areas"
            aria-labelledby="p-areas-h"
            className="bg-apollo-surface border-apollo-border flex min-w-0 scroll-mt-36 flex-col gap-1 rounded-xl border px-6 py-5"
            data-testid="scholar-portfolio-areas"
          >
            <div className="mb-2 flex flex-col gap-1">
              <h2 id="p-areas-h" className={H2}>
                By research area
              </h2>
              <span className="text-muted-foreground text-[13px]">
                Which lines of work sit where, for areas with {MIN_SCHOLAR_AREA_PAPERS} or more of these papers. Each square is a
                paper, coloured by stage as above; a paper can count in more than one area.
              </span>
            </div>
            {data.areas.length === 0 ? (
              <p className="text-muted-foreground border-apollo-border border-t py-3 text-sm">
                No research area has {MIN_SCHOLAR_AREA_PAPERS} or more of these papers.
              </p>
            ) : (
              <>
                {data.areas.slice(0, AREAS_SHOWN).map(areaRow)}
                {data.areas.length > AREAS_SHOWN && (
                  <details className="group" data-testid="scholar-portfolio-more-areas">
                    <summary className={cn(LINK, SUMMARY_NO_MARKER, "border-apollo-border cursor-pointer border-t py-3 text-sm print:hidden")}>
                      <span className="group-open:hidden">
                        Show {data.areas.length - AREAS_SHOWN} more area{data.areas.length - AREAS_SHOWN === 1 ? "" : "s"}
                      </span>
                      <span className="hidden group-open:inline">Show fewer areas</span>
                    </summary>
                    {data.areas.slice(AREAS_SHOWN).map(areaRow)}
                  </details>
                )}
              </>
            )}
          </section>

          {/* Funding and clinical trials (spec K7): two folded summaries. */}
          <section
            id="funding"
            aria-labelledby="funding-h"
            className="bg-apollo-surface border-apollo-border flex min-w-0 scroll-mt-36 flex-col rounded-xl border px-6 py-5"
            data-testid="scholar-portfolio-funding"
          >
            <h2 id="funding-h" className={cn(H2, "mb-2")}>
              Funding and clinical trials
            </h2>
            <ActivityFold
              testId="scholar-portfolio-grants"
              summary={
                data.grants.length === 0
                  ? "No awards in these years."
                  : `${data.grants.length.toLocaleString()} award${data.grants.length === 1 ? "" : "s"}${grantsStaged ? "" : " · stages appear here when grant staging ships"}`
              }
              chips={
                grantsStaged && (
                  <span className="ml-2 inline-flex flex-wrap gap-1.5 align-middle" data-testid="scholar-portfolio-grant-stages">
                    {STAGE_BUCKETS.map((k) => {
                      const rows = data.grants.filter((g) => (g.stage ?? "none") === k);
                      if (rows.length === 0) return null;
                      return (
                        <PanelCount
                          key={k}
                          n={rows.length}
                          className="border-apollo-border inline-flex items-center gap-1 rounded-full border px-2 py-px text-xs no-underline"
                          label={`${rows.length} ${code(k)} award${rows.length === 1 ? "" : "s"}`}
                          testId={`scholar-portfolio-grant-stage-${k}`}
                          spec={{
                            key: `grants-${k}`,
                            title: `${scholar.name}: ${code(k)} awards`,
                            who: { cwid: scholar.cwid, name: scholar.name },
                            note: yearsLabel,
                            kind: "items",
                            n: rows.length,
                            noun: ["award", "awards"],
                            rows: rows.map((g) => grantItemRow(g, rolesOf(g, scholar.cwid).join(", "))),
                          }}
                        >
                          <StageSwatch k={k} />
                          {code(k)} {rows.length}
                        </PanelCount>
                      );
                    })}
                  </span>
                )
              }
              note={`Awards active ${yearsLabel} where they are PI, Co-PI or subaward PI, from WCM sponsored research and NIH RePORTER records. Each award counts once, renewal years included.${p.areas.length > 0 ? " Under an area filter, only grants with a research area are listed." : ""}`}
              spec={{
                key: "grants",
                title: `${scholar.name}: awards`,
                who: { cwid: scholar.cwid, name: scholar.name },
                kind: "items",
                noun: ["award", "awards"],
                rows: data.grants.map((g) => grantItemRow(g, rolesOf(g, scholar.cwid).join(", "))),
              }}
            >
              {data.grants.map((g) => (
                <GrantRow key={g.key} g={g} roles={rolesOf(g, scholar.cwid)} staged={grantsStaged} />
              ))}
            </ActivityFold>
            <ActivityFold
              id="trials"
              testId="scholar-portfolio-trials"
              summary={
                data.trials.length === 0
                  ? "No clinical trials in these years."
                  : data.trials.length === 1
                    ? [
                        "1 clinical trial",
                        data.trials[0].title,
                        `${data.trials[0].startYear}–${data.trials[0].endYear ?? ""}`,
                        data.trials[0].trialPhase ?? "no trial phase",
                      ].join(" · ")
                    : `${data.trials.length.toLocaleString()} clinical trials`
              }
              note={`Trials active ${yearsLabel} with them as principal investigator, staged by trial phase.${p.areas.length > 0 ? " Under an area filter, only trials with a research area are listed." : ""}`}
              spec={{
                key: "trials",
                title: `${scholar.name}: clinical trials`,
                who: { cwid: scholar.cwid, name: scholar.name },
                kind: "items",
                noun: ["clinical trial", "clinical trials"],
                rows: data.trials.map((t) => trialItemRow(t, "Principal investigator")),
              }}
            >
              {data.trials.map((x) => (
                <TrialRow key={x.key} t={x} />
              ))}
            </ActivityFold>
          </section>

        </div>
      </ReportLayout>
      </CountPanelProvider>
      </PublicationModalProvider>
    </div>
  );
}

/** One paper in Publications by year: a square that opens the paper (spec K4). */
// ponytail: one Radix tooltip per paper (the spec's per-square hover); a few hundred
// hydrate fine, share one delegated tooltip if a scholar's page gets slow.
function PaperSquare({ w, faded }: { w: ScholarPaper; faded: boolean }) {
  const k = w.stage ?? "none";
  const title = pubTitleAccessibleName(w.title).replace(/\.+$/, "");
  const meta = [w.journal, String(w.year)].filter(Boolean).join(" · ");
  const stage = w.part && w.part !== "unlabelled" ? `${stageName(k)} · ${T0_SUBSTAGE_LABELS[w.part]}` : stageName(k);
  return (
    <HoverTooltip text={`${title}. ${meta}. ${stage}`} body={<TipBody title={title} lines={[meta, stage]} action="Click to open the publication" />} wide>
      <PaperSquareButton pmid={w.pmid} label={`${title} (${w.year}, ${stage}). Opens the publication.`}>
        <Square k={k} faded={faded} part={w.part} />
      </PaperSquareButton>
    </HoverTooltip>
  );
}

/** A Publications row (spec K5): the title opens the publication modal, the
 *  PMID links to PubMed and copies; the stage badge focuses the stage. */
/** The per-scholar list behind a row's reach chips: Bibliometrics' `part=paper-docs`,
 *  under the same `authorizeCvExport` gate this page passed. */
const BIBLIOMETRICS_PATH = "/api/edit/bibliometrics";

function PaperRow({
  w,
  areas,
  focusHref,
  endpoint,
}: {
  w: ScholarPaper;
  /** The paper's research areas, strongest first: each narrows the page to it. */
  areas: { id: string; label: string; href: string; picked: boolean }[];
  focusHref: (k: StageBucket) => string;
  /** The paper's `paper-docs` request, for Report 27's count chips (spec K5). */
  endpoint: string;
}) {
  const pubmed = `https://pubmed.ncbi.nlm.nih.gov/${w.pmid}/`;
  const k = w.stage ?? "none";
  // Report 27's chips, in its type order, for each type with a count; each lists the
  // paper's citing documents of that type inside the row.
  const chips: RowChip[] = REACH_TYPE_ORDER.filter((t) => w.reach[t] > 0).map((t) => ({
    type: t,
    label: reachTypeCount(t, w.reach[t]),
  }));
  return (
    <li className="border-apollo-border flex flex-col gap-1.5 border-t py-3.5 print:break-inside-avoid" data-testid="scholar-portfolio-paper">
      <span>
        <PaperTitle pmid={w.pmid} title={w.title.trim().replace(/\.+$/, "")} className="text-sm leading-[1.45]" />
      </span>
      <span className="text-muted-foreground flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs">
        {w.journal && (
          <>
            <span className="italic">{w.journal}</span>
            <span aria-hidden>·</span>
          </>
        )}
        <span className="tabular-nums">{w.year}</span>
        <span aria-hidden>·</span>
        <span>{ROLE_LABEL[w.role]}</span>
        <span aria-hidden>·</span>
        <span className="tabular-nums">
          PMID{" "}
          <a href={pubmed} target="_blank" rel="noopener noreferrer" className={LINK}>
            {w.pmid}
          </a>
          <CopyPmid pmid={w.pmid} />
        </span>
      </span>
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Link href={focusHref(k)} aria-label={`Focus the page on ${code(k)}`} className="inline-flex rounded-full hover:opacity-85" data-testid="paper-stage">
          {w.stage ? (
            <StageTag stage={w.stage} />
          ) : (
            <NoStageTag />
          )}
        </Link>
        <SubstageTags part={w.part} />
        <PaperAreas areas={areas} />
      </span>
      {chips.length > 0 && (
        <div className="-mt-1 print:hidden" data-testid="scholar-portfolio-paper-reach">
          <RowCitations
            chips={chips}
            hot={null}
            total={0}
            endpoint={endpoint}
            notable={null}
            leading={<span className="text-muted-foreground text-xs">Cited in</span>}
          />
        </div>
      )}
    </li>
  );
}

/** Funding or Clinical trials, folded (spec K7): a summary line whose button
 *  opens the list in the side panel. The list also prints, under the line. */
function ActivityFold({
  id,
  summary,
  chips,
  note,
  testId,
  spec,
  children,
}: {
  id?: string;
  summary: string;
  /** Drawn after the summary: count chips that open their own lists (a grant's stages, spec L). */
  chips?: React.ReactNode;
  note: string;
  testId: string;
  spec: Omit<Extract<PanelSpec, { kind: "items" }>, "n" | "note">;
  children: React.ReactNode[];
}) {
  return (
    <div id={id} className="border-apollo-border scroll-mt-36 border-t" data-testid={testId}>
      <p className={cn("m-0 flex items-baseline justify-between gap-3 py-3 text-sm", children.length === 0 && "text-muted-foreground")}>
        <span className="min-w-0">
          {summary}
          {chips}
        </span>
        {children.length > 0 && (
          <span className="shrink-0 text-[13px] print:hidden">
            <PanelCount n={children.length} display="Show list" label={`Show the list: ${summary}`} spec={{ ...spec, note, n: children.length }} testId={`${testId}-open`} />
          </span>
        )}
      </p>
      {children.length > 0 && (
        <div className="hidden print:block">
          <p className="text-muted-foreground m-0 pb-2 text-[13px]">{note}</p>
          <ul className="m-0 list-none p-0">{children}</ul>
        </div>
      )}
    </div>
  );
}

/** A grant's or trial's stage tag, or the No stage pill. */
function ActivityStage({ stage }: { stage: TranslationalStage | null }) {
  return (
    <span>
      {stage ? (
        <StageTag stage={stage} />
      ) : (
        <NoStageTag />
      )}
    </span>
  );
}

/** `staged`: one of the scholar's awards has a stage (spec L); until then none shows one. */
function GrantRow({ g, roles, staged }: { g: PortfolioGrant; roles: string[]; staged: boolean }) {
  return (
    <li className="border-apollo-border flex flex-col gap-1.5 border-t py-3.5 print:break-inside-avoid" data-testid="scholar-portfolio-grant">
      <span className="text-muted-foreground flex flex-wrap items-center gap-x-1.5 text-xs">
        <span>{roles.join(", ")}</span>
        <span aria-hidden>·</span>
        <span className="tabular-nums">
          {g.start.slice(0, 4)}–{g.end.slice(0, 4)}
        </span>
      </span>
      <span className="text-sm leading-[1.45]">{g.title}</span>
      <span className="text-muted-foreground flex flex-wrap items-center gap-x-1.5 text-xs">
        <span>{g.funder}</span>
        {g.awardNumber && (
          <>
            <span aria-hidden>·</span>
            <span className="tabular-nums">Award {g.awardNumber}</span>
          </>
        )}
      </span>
      {staged && <ActivityStage stage={g.stage} />}
    </li>
  );
}

function TrialRow({ t }: { t: PortfolioTrial }) {
  return (
    <li className="border-apollo-border flex flex-col gap-1.5 border-t py-3.5 print:break-inside-avoid" data-testid="scholar-portfolio-trial">
      <span className="text-muted-foreground flex flex-wrap items-center gap-x-1.5 text-xs">
        {t.trialPhase && (
          <>
            <span>{t.trialPhase}</span>
            <span aria-hidden>·</span>
          </>
        )}
        <span>Principal investigator</span>
        <span aria-hidden>·</span>
        <span className="tabular-nums">
          {t.startYear}–{t.endYear ?? ""}
        </span>
        {t.status && (
          <>
            <span aria-hidden>·</span>
            <span>{t.status.charAt(0) + t.status.slice(1).toLowerCase()}</span>
          </>
        )}
      </span>
      <span className="text-sm leading-[1.45]">{t.title}</span>
      <span className="text-muted-foreground text-xs">
        {t.nct ? (
          <a href={`https://clinicaltrials.gov/study/${t.nct}`} target="_blank" rel="noopener noreferrer" className={LINK}>
            {t.nct}
          </a>
        ) : (
          <>Protocol {t.protocolNumber}</>
        )}
      </span>
      <ActivityStage stage={t.stage} />
    </li>
  );
}
