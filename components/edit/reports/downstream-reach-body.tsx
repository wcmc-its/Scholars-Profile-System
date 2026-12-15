/**
 * Report 27 — "Downstream reach" body. Report 24's shell (`ReportLayout`,
 * `ReportCard`) with report 27's own filter panel (`downstream-reach-rail.tsx`), tabs (`StatTabs`), pager and Download button,
 * the neutral stage tag (report 26's `StageTag`) and the public publication
 * modal. Every tab lists rows, not tables (spec F3, G1, G2).
 *
 * The report header (report header standard, 2026-12-02) holds the static
 * definition (`subtitle`), the download (`aside`) and the method (`about`).
 * The top of the body (spec F2): the scope line (every active filter as a
 * pill), the headline rate (the first reach group's share), the reach
 * bar and its legend, the cited-by filters, and the years behind a
 * disclosure. Under the headline, the split line (Paul, 2026-11-30): the
 * papers cited beyond reviews in two parts, those cited by guidelines and
 * policy, registered trials or patents, and those cited by clinical studies
 * only. One name per concept (design round, 2026-11-30): a citing type goes
 * by its label everywhere (`REACH_TYPE_LABEL`, lowercased in a sentence, a
 * pill or a chip), in the type order; a reach group by its name
 * (`reachGroupLabel`); the headline's sentence alone spells the first group
 * out; "papers", never "publications", but for the Publications tab and
 * sheet; "Download", never "export". The Publications tab (spec F3): one row per
 * paper, grouped by reach group, with count chips that list the paper's
 * citing documents in the row, and the highlighted citing document only for
 * a paper a guideline, trial or patent cites. The Citing documents tab (spec G1): rows grouped by type, the
 * systematic reviews folded, each with a "Cites" line naming the WCM papers
 * it cites. The People tab (spec G2): one row per person, the share of their
 * papers in scope cited beyond reviews, and chips that list their papers of
 * a type in the row (the `person-papers` route).
 *
 * THE RULE (plan, "The rule this plan is built on"): no number without a link
 * to the paged list of exactly the records it counts.
 *   - The headline, the split line (`sub`), the legend, the cited-by filters,
 *     the group headers and the folded reviews bar link to the Publications
 *     view under the query string they were counted with (`reachLinks`).
 *   - The baseline, the too-young count and the year strip count other
 *     selections than the page's, so each opens its papers in the count panel
 *     (`PanelCount`, the `papers` route under the same query string) and
 *     keeps the Publications view as the panel's "Open in the report".
 *   - A row's count chip is a button that lists that paper's citing documents
 *     of the type in the row (the `paper-docs` route, the same list as the
 *     Citing documents view filtered to the paper and type, which the list
 *     links to); "All N citing documents ›", the chip row's last item, lists
 *     every type.
 *   - A Citing documents group header and the folded reviews bar link to
 *     that type's documents alone; a row's "Cites" names each paper, a link
 *     to it alone on Publications, and its "all N" opens the Publications
 *     view filtered to that document.
 *   - A People row's papers in scope, papers cited beyond reviews and each
 *     chip open the Publications view filtered to that person (first or
 *     senior author): every paper in scope, the first reach group, or the
 *     cited-by filter of that type, which the chip's in-row list matches.
 *   - The header's cited-by filters apply on the open tab (spec G); their
 *     count is the list each opens there (`reachLinks.citedByHere`): that
 *     type's documents on Citing documents, the people with a paper it cites
 *     on People, else the papers it cites. The reach bar legend switches to
 *     Publications.
 *   - The rail shows no counts beside its options, and a tab that was not
 *     loaded carries no count. The open Publications tab counts the list on
 *     the page (the pager's total) and links to it; any other tab counts the
 *     list its link opens: the cited-by filter kept, the search dropped. So
 *     the People tab counts everyone listed, whatever the search. The open
 *     Citing documents tab under its search (title or id) is as Publications:
 *     it counts the matches on the page and links to them, and each group
 *     header counts its type's matches, linked to the search narrowed to it.
 *   - A selection too wide to list its citing documents (`docsWithheld`) shows
 *     a message in place of the list, and no count of citing documents: not on
 *     the tab, and no pager. The one number in the message, the cited papers,
 *     links to the Publications view that lists them.
 *   - Every count's link is named for what it opens (`aria-label`), not by
 *     its digits alone.
 *
 * Filters, search, sort, the cited-by and group filters, tab and page are the
 * URL: every toggle here is a link, and works without JS. Parser, access
 * scope, loaders, chips and the workbook live in
 * `lib/edit/downstream-reach-report.ts`; the download route
 * (`/api/edit/reports/downstream-reach`) takes the same query string.
 */
import { StatTabs, type StatTab } from "@/components/edit/reports/stat-tabs";
import { Fragment, type ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { CountPanelProvider, PanelCount } from "@/components/edit/bibliometrics-count-panel";
import { FiltersSheet } from "@/components/edit/filters-sheet";
import {
  ExternalLink,
  LINK,
  Pager,
  personCardFooter,
  PubMeta,
  SearchField,
  SortSelect,
  Toolbar,
  toSearchParams,
  type PersonFooter,
} from "@/components/edit/reports/citation-report-parts";
import {
  AreaList,
  AuthorList,
  PaperTitle,
  PersonChips,
  ReachPersonName,
  RowCitations,
} from "@/components/edit/reports/downstream-reach-client";
import {
  DownstreamReachRail,
  REACH_SHEET_OPEN_KEY,
  reachActiveFilters,
  reachScopeItems,
} from "@/components/edit/reports/downstream-reach-rail";
import { AboutEntries, FilterChips, ReportCard, ReportDownload, ReportLayout } from "@/components/edit/reports/report-ui";
import { PubTitle } from "@/components/publication/pub-html";
import { PublicationModalProvider } from "@/components/publication/publication-modal";
import { StageTag } from "@/components/edit/reports/translational-portfolio-body";
import { HeadshotAvatar } from "@/components/scholar/headshot-avatar";
import { Button } from "@/components/ui/button";
import { loadDataQualityFacets } from "@/lib/api/data-quality";
import { db } from "@/lib/db";
import { bibliometricsHref, loadBibliometricsAccess } from "@/lib/edit/bibliometrics-access";
import {
  DEFAULT_STAGES,
  docsTooWide,
  hasReachSplit,
  isDownstreamReachReportEnabled,
  isReachDefault,
  loadModalHidden,
  loadReach,
  loadReachAreas,
  loadReachBaseline,
  MIN_REACH_PAPERS,
  parseReachParams,
  REACH_COUNTING_RULE,
  REACH_DEFINITION,
  REACH_DOC_SORT_LABEL,
  REACH_DOCS_CAP,
  REACH_DOCS_NARROW_HINT,
  REACH_DOCS_PAPER_CEILING,
  REACH_GROUP_RULE,
  REACH_LIST_CAP,
  REACH_OWN_WORK_RULE,
  REACH_PAGE_SIZE,
  REACH_PEOPLE_RULE,
  REACH_PEOPLE_SORT_LABEL,
  REACH_PEOPLE_SORT_ORDER,
  REACH_REVIEW_RULE,
  REACH_SORT_LABEL,
  REACH_SORT_ORDER,
  REACH_SOURCES,
  REACH_STRIP_YEARS,
  REACH_STAGE_RULE,
  REACH_SUB_TYPES,
  REACH_TYPE_CITED,
  REACH_TYPE_DEFINITION,
  REACH_TYPE_LABEL,
  REACH_TYPE_NOUN,
  REACH_TYPE_ORDER,
  REACH_TYPES,
  reachAuthorList,
  loadPeopleOutsideTypes,
  peoplePositions,
  reachBaselineLabel,
  reachBaselineParams,
  reachGroupLabel,
  reachGroupOf,
  reachGroupShort,
  reachLinks,
  reachPersonShare,
  reachPhrase,
  reachQueryString,
  reachShare,
  reachSubLabel,
  reachSubOf,
  reachTotal,
  reachTypeCount,
  reachWindowCutoff,
  reachYoungParams,
  resolveReachParams,
  tickedTypes,
  withReachDocDetails,
  withReachPublicationDetails,
  type ReachDocRow,
  type ReachDocSort,
  type ReachGroup,
  type ReachNotable,
  type ReachParams,
  type ReachPeopleSort,
  type ReachPersonRow,
  type ReachPubRow,
  type ReachSort,
  type ReachSub,
  type ReachType,
} from "@/lib/edit/downstream-reach-report";
import {
  canViewPatentCitationsReport,
  parsePatentCitationParams,
  patentCitationQueryString,
} from "@/lib/edit/patent-citations-report";
import { appendPersonTypes, unitLabels } from "@/lib/edit/person-filter";
import {
  canSeeT0Substage,
  T0_SUBSTAGE_DEFINITIONS,
  T0_SUBSTAGE_INTERNAL_NOTE,
  T0_SUBSTAGE_LABELS,
  T0_SUBSTAGE_LIMIT,
  T0_SUBSTAGES,
  THERAPY_DEFINITION,
  THERAPY_LABEL,
} from "@/lib/edit/t0-substage";
import {
  canViewPolicyCitationsReport,
  loadPersonNames,
  parsePolicyCitationParams,
  policyCitationQueryString,
} from "@/lib/edit/policy-citations-report";
import { reportMetaFor } from "@/lib/edit/report-meta";
import type { AdminReportProps, ReportRender } from "@/lib/edit/report-registry";
import {
  canViewTranslationalPortfolioReport,
  parsePortfolioReportParams,
  portfolioQueryString,
} from "@/lib/edit/translational-portfolio-report";
import { cn, htmlToPlainText } from "@/lib/utils";

/** The headline rate: big, and a link like every count. */
const BIG = "text-[30px] leading-[1.2] font-semibold tracking-[-0.025em] tabular-nums";
const TEST = "downstream-reach";

const noun = (n: number, [one, many]: readonly [string, string]) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const capitalize = (s: string) => s[0].toUpperCase() + s.slice(1);
const PAPERS: [string, string] = ["paper", "papers"];
/** The count panel's list of papers: the Publications view under a count's own query string. */
const PAPERS_API = "/api/edit/reports/downstream-reach/papers";

/** A reach group's colour: the first group navy, reviews-only gray, not cited the empty track. */
const GROUP_FILL: Record<ReachGroup, string> = {
  reach: "bg-apollo-slate",
  reviews: "bg-muted-foreground/45",
  none: "bg-apollo-surface-2 border border-apollo-border",
};

// The filter chips and the panel share their words (`downstream-reach-rail.tsx`).
export { reachScopeItems } from "@/components/edit/reports/downstream-reach-rail";

/** The row's most notable citing document (spec C): its kind, then the
 *  registry id, phase and status, or the patent number, journal or issuing
 *  body, and the year; then the full title, linked to the source record. */
function NotableContent({ doc }: { doc: ReachNotable }) {
  const parts = [doc.id, doc.facts, doc.type === "trial" ? null : doc.year].filter((x) => x !== null && x !== "");
  const title = htmlToPlainText(doc.title, Number.POSITIVE_INFINITY);
  return (
    <>
      <span className="bg-apollo-surface-2 mr-1.5 rounded px-1.5 py-px text-[11.5px] font-medium">{doc.kind}</span>
      {parts.length > 0 && (
        <span className="text-muted-foreground" data-not-a-count>
          {parts.join(" · ")} ·{" "}
        </span>
      )}
      <ExternalLink href={doc.url} title={title}>
        {title}
      </ExternalLink>
    </>
  );
}

/** One Publications row (spec F3): the title (it opens the publication
 *  modal), the metadata line with the stage when one is assigned, the
 *  research areas and the authors as text, the count chips, and the
 *  citing-document line. */
function PubRowView({
  r,
  types,
  hot,
  hidden,
  areas,
  docsHref,
  endpoint,
  onePerson,
}: {
  r: ReachPubRow;
  /** The paper's research areas, checked ones first, then by score: each
   *  narrows the list to it. Two are shown, then "+N". */
  areas: { id: string; label: string; href: string; picked: boolean }[];
  /** The ticked types. */
  types: readonly ReachType[];
  /** The cited-by filter's type. */
  hot: ReachType | null;
  /** The publication modal will not open this paper (`loadModalHidden`). */
  hidden: boolean;
  /** The Citing documents view filtered to the paper and a type (null: every ticked type). */
  docsHref: (type: ReachType | null) => string;
  /** The `paper-docs` route for this paper. */
  endpoint: string;
  /** The one person selected, if exactly one: their row shows just their position. */
  onePerson: string | null;
}) {
  const authors = reachAuthorList(r, onePerson);
  // The meta line's parts after the year, a middot between them.
  const extra = [
    r.stage !== "none" && (
      <span data-testid="pub-row-stage">
        <StageTag stage={r.stage} />
        {/* The T0 part and the therapy tag (internal only): set only for a viewer who can see the split. */}
        {(r.part === "mech" || r.part === "animal") && <> · {T0_SUBSTAGE_LABELS[r.part]}</>}
      </span>
    ),
    r.therapy === true && (
      <span
        className="text-apollo-ink-2 border-apollo-border inline-flex rounded-full border bg-white px-2 py-px text-xs leading-normal"
        data-testid="pub-row-therapy"
      >
        {THERAPY_LABEL}
      </span>
    ),
    areas.length > 0 && <AreaList areas={areas} />,
    authors.length > 0 && <AuthorList authors={authors} />,
  ].filter(Boolean);
  return (
    <article className="border-apollo-border border-b px-4 py-3.5" data-testid={`${TEST}-pub-row`}>
      <h4 className="m-0 text-[14.5px] leading-snug">
        {hidden ? (
          <span className="font-medium">
            <PubTitle value={r.title} />
          </span>
        ) : (
          <PaperTitle pmid={r.pmid} title={r.title} />
        )}
      </h4>
      <div className="text-muted-foreground mt-0.5 text-[12.5px] leading-normal" title={r.journal ?? undefined}>
        <PubMeta
          pub={{ ...r, journal: r.journalAbbrev ?? r.journal }}
          copy
          extra={
            extra.length > 0 ? (
              <>
                {extra.map((part, i) => (
                  <Fragment key={i}>
                    {i > 0 && " · "}
                    {part}
                  </Fragment>
                ))}
              </>
            ) : undefined
          }
        />
      </div>
      <RowCitations
        chips={REACH_TYPE_ORDER.filter((t) => types.includes(t) && r[t] > 0).map((t) => ({
          type: t,
          label: reachTypeCount(t, r[t]),
          docsHref: docsHref(t),
        }))}
        hot={hot}
        total={reachTotal(r, types)}
        allHref={docsHref(null)}
        endpoint={endpoint}
        // The highlighted line only for a paper a guideline, trial or patent
        // cites (Paul, 2026-11-30): for one cited only by clinical studies or
        // reviews it adds height and nothing the chips do not open.
        notable={
          r.notable && reachSubOf(r, types) === "gtp" && REACH_SUB_TYPES.includes(r.notable.type) ? (
            <NotableContent doc={r.notable} />
          ) : null
        }
      />
    </article>
  );
}

/** A reach group's colour swatch. */
function Swatch({ g }: { g: ReachGroup }) {
  return <span aria-hidden className={cn("inline-block size-[11px] shrink-0 rounded-[3px]", GROUP_FILL[g])} />;
}

/** A Citing documents row (spec G1): the title, linked to the source record,
 *  the year at the right; then the type tag and the C line for its type (a
 *  trial's NCT ID, phase and status; a guideline's issuing body; a clinical
 *  study's or review's journal; a patent's number); then the "Cites" line,
 *  each WCM paper a link that opens it alone on the Publications tab. */
function DocRowView({
  d,
  paperHref,
  papersHref,
}: {
  d: ReachDocRow;
  /** The Publications view listing exactly that paper (`reachLinks.paper`). */
  paperHref: (pmid: string) => string;
  /** The Publications view filtered to this document; null when the URL can
   *  carry no more `doc` filters (the count is then not shown). */
  papersHref: string | null;
}) {
  const title = htmlToPlainText(d.title, Number.POSITIVE_INFINITY);
  const line = [d.source, d.facts].filter((x): x is string => !!x);
  const cites = (d.cites ?? []).slice(0, DOC_CITES_SHOWN);
  const all = papersHref ? (
    <Link href={papersHref} aria-label={`${noun(d.papers, PAPERS)} cited by this document`} className={LINK}>
      {d.cites ? `all ${d.papers.toLocaleString()}` : d.papers.toLocaleString()}
    </Link>
  ) : null;
  return (
    <article
      className="border-apollo-border grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 border-b px-4 py-3"
      data-testid={`${TEST}-doc-row`}
    >
      <h4 className="m-0 text-[14px] leading-snug font-semibold">
        <ExternalLink href={d.url} className="font-semibold">
          {title}
        </ExternalLink>
      </h4>
      <span className="text-muted-foreground text-[13px] tabular-nums" data-not-a-count>
        {d.year}
      </span>
      <div className="text-muted-foreground col-span-2 text-[12.5px]" data-not-a-count>
        <span className="bg-apollo-surface-2 text-foreground mr-1.5 rounded px-1.5 py-px text-[11.5px] font-medium">{d.kind}</span>
        {line.join(" · ")}
      </div>
      <div className="text-muted-foreground col-span-2 text-[12.5px]" data-testid={`${TEST}-doc-cites`}>
        {d.cites ? (
          <>
            Cites{" "}
            {cites.map((c, i) => (
              <Fragment key={c.pmid}>
                {i > 0 && " · "}
                <Link href={paperHref(c.pmid)} className={LINK} title={htmlToPlainText(c.title, Number.POSITIVE_INFINITY)}>
                  {htmlToPlainText(c.title, 80)}
                </Link>
              </Fragment>
            ))}
            {d.papers > cites.length &&
              (all ? (
                <>
                  {" · "}
                  {all}
                </>
              ) : (
                <span> · and more: remove a &ldquo;Cited by&rdquo; filter to open them all</span>
              ))}
          </>
        ) : all ? (
          <>Cites {all} WCM {d.papers === 1 ? "paper" : "papers"}</>
        ) : (
          <span>Remove a &ldquo;Cited by&rdquo; filter to open the papers it cites</span>
        )}
      </div>
    </article>
  );
}

/** The papers a Citing documents row names before "all N". */
const DOC_CITES_SHOWN = 3;

/** A People row (spec G2), shaped as report 26's scholar row: the headshot;
 *  the name (the hover card, and a link to the full bibliometrics report when
 *  the viewer may open it); title and org unit on one line; then the papers
 *  in scope and those cited beyond reviews, each a link to its list, with the
 *  share from `REACH_SHARE_MIN_PAPERS` in scope up. At the right the reach
 *  bar as in the header, and under it the citing types with the person's
 *  papers each cites. Below 768px the right column drops under the left. */
function PersonRowView({
  r,
  types,
  hot,
  bibliometrics,
  footer,
  links,
  href,
}: {
  r: ReachPersonRow;
  types: readonly ReachType[];
  hot: ReachType | null;
  bibliometrics: string | null;
  footer: PersonFooter;
  links: ReturnType<typeof reachLinks>;
  href: (q: string) => string;
}) {
  const share = reachPersonShare(r);
  const reviewsOnly = r.papers - r.beyond;
  const width = (n: number) => `${(n / Math.max(1, r.scope)) * 100}%`;
  const sub = [r.title, r.orgUnit].filter(Boolean).join(" · ");
  const chips = REACH_TYPE_ORDER.filter((t) => types.includes(t)).map((t) => {
    const q = links.personCitedBy(r.cwid, t);
    return {
      type: t,
      name: REACH_TYPE_LABEL[t],
      label: REACH_TYPE_NOUN[t][1],
      count: r[t],
      openHref: href(q),
      endpoint: `/api/edit/reports/downstream-reach/person-papers?${q}`,
    };
  });
  return (
    <article
      className="border-apollo-border grid grid-cols-[40px_minmax(0,1fr)] gap-x-3 border-b px-4 py-3 md:grid-cols-[40px_minmax(0,1fr)_320px] md:gap-x-6 print:break-inside-avoid"
      data-testid={`${TEST}-person-row`}
    >
      <HeadshotAvatar cwid={r.cwid} preferredName={r.name} size="roster" />
      <div className="flex min-w-0 flex-col">
        <span className="self-start text-sm font-medium">
          <ReachPersonName cwid={r.cwid} name={r.name} href={bibliometrics} footer={footer(r.cwid)} testId={`${TEST}-person-name`} />
        </span>
        {sub && (
          <span className="text-muted-foreground truncate text-xs" title={sub} data-not-a-count data-testid={`${TEST}-person-sub`}>
            {sub}
          </span>
        )}
        <span className="mt-1 text-[13px]" data-testid={`${TEST}-person-counts`}>
          <Link href={href(links.personScope(r.cwid))} aria-label={`${noun(r.scope, PAPERS)} by ${r.name} in scope`} className={LINK}>
            <span className="font-semibold tabular-nums">{r.scope.toLocaleString()}</span> {r.scope === 1 ? "paper" : "papers"} in scope
          </Link>
          {" · "}
          <Link
            href={href(links.personBeyond(r.cwid))}
            aria-label={`${noun(r.beyond, PAPERS)} by ${r.name} cited beyond reviews`}
            className={LINK}
          >
            <span className="font-semibold tabular-nums">{r.beyond.toLocaleString()}</span> cited beyond reviews
            {share !== null && ` (${reachShare(r.beyond, r.scope)})`}
          </Link>
        </span>
      </div>
      <PersonChips chips={chips} hot={hot} name={r.name}>
        <div
          role="img"
          aria-label={`${noun(r.beyond, PAPERS)} cited beyond reviews, ${reviewsOnly.toLocaleString()} cited by reviews only, ${(r.scope - r.papers).toLocaleString()} not cited downstream, of ${r.scope.toLocaleString()} in scope`}
          className="bg-apollo-surface-2 flex h-2 w-full overflow-hidden rounded"
          data-testid={`${TEST}-person-bar`}
        >
          <span className={cn("block h-full", GROUP_FILL.reach)} style={{ width: width(r.beyond) }} />
          <span className={cn("block h-full", GROUP_FILL.reviews)} style={{ width: width(reviewsOnly) }} />
        </div>
      </PersonChips>
    </article>
  );
}

export async function renderDownstreamReachReport({
  session,
  searchParams,
  basePath,
}: AdminReportProps): Promise<ReportRender> {
  // The page gate (`canViewDownstreamReachReport`) is the access check; this
  // only repeats its flag half, so with the flag off nothing below runs.
  if (!isDownstreamReachReportEnabled()) notFound();
  // The T0 split is for WCM sign-ins with its flag on: anyone else's `stage=T0-mech` or `therapy` is dropped here.
  const params = await resolveReachParams(
    parseReachParams(toSearchParams(searchParams), { t0Substage: canSeeT0Substage(session) }),
  );
  const { view } = params;
  const types = tickedTypes(params);
  const offset = (params.page - 1) * REACH_PAGE_SIZE;
  const [facets, areas, data, baseline, sisters] = await Promise.all([
    loadDataQualityFacets(db.read, {
      selection: { types: params.types, unitValues: params.units, insts: params.insts },
    }),
    loadReachAreas(params),
    loadReach(params, { views: [view], limit: REACH_PAGE_SIZE, offset, docCites: true, tabCounts: true }),
    // A research area or unit set: the same figure without them (spec D3).
    loadReachBaseline(params),
    // Reports 24, 25 and 26, for the links beside "All reports" and in the
    // defaults note: each only when the viewer may open it.
    Promise.all(
      (
        [
          ["24", canViewPolicyCitationsReport(session)],
          ["25", canViewPatentCitationsReport(session)],
          ["26", canViewTranslationalPortfolioReport(session)],
        ] as const
      ).map(async ([key, may]) => ((await may) ? reportMetaFor(key) : null)),
    ),
  ]);
  const people = (data.people ?? []).slice(offset, offset + REACH_PAGE_SIZE);
  const pagePmids = data.pubs.map((r) => r.pmid);
  const [pubs, hidden, docs, names, outsideTypes] = await Promise.all([
    withReachPublicationDetails(params, data.pubs),
    // Papers the public modal will not open at all: a plain title.
    loadModalHidden(pagePmids),
    withReachDocDetails(data.docs),
    loadPersonNames(params, data.people ?? []),
    loadPeopleOutsideTypes(params),
  ]);
  // One decision for everyone named on this page, not one per row.
  const mayOpenBibliometrics = await loadBibliometricsAccess(
    view === "people" ? people.map((r) => r.cwid) : [],
  );
  const labels = unitLabels(facets);
  const areaLabel = new Map(areas.map((a) => [a.id, a.label]));
  const href = (q: string) => `${basePath}?${q}`;
  const reachLabels = { units: labels, people: names, areas: areaLabel };
  const scope = reachScopeItems(params, reachLabels, href);
  /** The list behind each number (`reachLinks`). */
  const links = reachLinks(params);
  const baselineLinks = reachLinks(reachBaselineParams(params));
  const young = reachYoungParams(params);
  // The filters the sister reports share ride along (who, units, years); each
  // keeps its own defaults for the rest. Reports 24 and 25 hold institutions
  // among the units (OR-ed), so an institution rides only with no other unit.
  const who = {
    types: params.types,
    units: params.units.length > 0 ? params.units : params.insts.map((i) => `inst:${i}`),
    people: params.people,
    positions: params.positions,
    basis: params.basis,
    from: params.from,
    to: params.to,
  };
  const portfolioQuery = new URLSearchParams();
  for (const u of params.units) portfolioQuery.append("unit", u);
  for (const i of params.insts) portfolioQuery.append("inst", i);
  // Every person type is `type=any` there too (no `type` is full-time faculty).
  appendPersonTypes(portfolioQuery, params.types);
  // Report 26 counts calendar years only.
  if (params.basis === "cy") for (const k of ["from", "to"] as const) if (params[k] !== null) portfolioQuery.set(k, String(params[k]));
  const [policyReport, patentReport, portfolioReport] = sisters;
  const related = [
    policyReport && {
      ...policyReport,
      href: `/edit/reports/${policyReport.slug}?${policyCitationQueryString(parsePolicyCitationParams(new URLSearchParams()), who)}`,
    },
    patentReport && {
      ...patentReport,
      href: `/edit/reports/${patentReport.slug}?${patentCitationQueryString(parsePatentCitationParams(new URLSearchParams()), who)}`,
    },
    portfolioReport && {
      ...portfolioReport,
      href: `/edit/reports/${portfolioReport.slug}?${portfolioQueryString(parsePortfolioReportParams(portfolioQuery))}`,
    },
  ].filter((x) => !!x);
  const relatedLink = (r: (typeof related)[number]) => (
    <Link href={r.href} className={LINK}>
      {r.name}
    </Link>
  );
  // Reports 24 and 25 count the same citing documents from wider defaults.
  const wider = related.filter((r) => r.key === "24" || r.key === "25");
  /** A count that opens its papers in the side panel (`PanelCount`), the
   *  report's own list one link away. `q` is that list's query string
   *  (`reachLinks`). A zero has no list: plain text. */
  const panelCount = (key: string, n: number, q: string, title: string, label: string) =>
    n === 0 ? (
      <span data-not-a-count>0</span>
    ) : (
      <PanelCount
        n={n}
        label={label}
        className=""
        spec={{
          key,
          title,
          note: "",
          kind: "items",
          n,
          noun: PAPERS,
          url: `${PAPERS_API}?${q}`,
          link: { href: href(q), label: "Open in the report" },
        }}
      />
    );
  const bibliometrics = (cwid: string) => (mayOpenBibliometrics.has(cwid) ? bibliometricsHref(cwid) : null);
  const personFooter: PersonFooter = (cwid) =>
    personCardFooter(
      href(reachQueryString(params, { view: "publications", q: "", showAll: false, people: [cwid] })),
      bibliometrics(cwid),
    );
  // A cited-by or group filter is something to reset too.
  // Never the bare URL: that is a first visit, which lands a unit
  // administrator on their own units (`reachLanding`). An explicit `view` is the
  // report's defaults over every unit, so Reset does not bounce back.
  const resetHref =
    isReachDefault(params) && params.cby === null && params.grp === null ? null : href(`view=${view}`);
  const rail = (
    <DownstreamReachRail
      basePath={basePath}
      params={params}
      facets={facets}
      labels={reachLabels}
      areas={areas}
      resetHref={resetHref}
      outsideTypes={outsideTypes}
    />
  );
  // A tab's count is the list its link opens, and the same number whatever
  // tab is open. Every tab link keeps the cited-by filter and drops the
  // search (`reachLinks.view`), so Publications counts every cited paper (or
  // the cited-by filter's papers), never the page's own list: what is folded,
  // searched or under a group filter is the pager's count. The one exception
  // is the open Citing documents tab under a search, which is the list on
  // the page.
  const docSearch = view === "documents" && params.q !== "";
  const tab = (v: ReachParams["view"], label: string, count: number | null): StatTab => ({
    key: v,
    label,
    count,
    href: href(view === v && docSearch ? reachQueryString(params) : links.view(v)),
    current: view === v,
    testId: `${TEST}-view-${v}`,
  });
  const { cby } = params;
  const tabCount = {
    publications: cby ? data.typePapers[cby] : data.pubTotal,
    documents: docSearch ? data.docTotal : cby ? (data.tabDocTypes?.[cby] ?? null) : data.tabDocAll,
    people: cby ? (data.peopleByType?.[cby] ?? null) : data.peopleTotal,
  };
  /** The tab's GET form: everything in the URL except what the form itself sets. */
  const toolbar = (own: Partial<ReachParams>, children: ReactNode) => (
    <Toolbar basePath={basePath} query={reachQueryString(params, own)} testId={`${TEST}-toolbar`}>
      {children}
    </Toolbar>
  );
  const pager = (total: number) => (
    <Pager
      page={params.page}
      total={total}
      pageSize={REACH_PAGE_SIZE}
      href={(page) => href(reachQueryString(params, { page }))}
      testId={`${TEST}-pager`}
    />
  );
  // Sort by (spec F3): Furthest reach, Most citing documents, the ticked types in the type order, Newest, Oldest.
  const sortOptions = Object.fromEntries(
    REACH_SORT_ORDER
      .filter((k) => !(REACH_TYPES as readonly string[]).includes(k) || types.includes(k as ReachType))
      .map((k) => [k, REACH_SORT_LABEL[k]]),
  ) as Record<ReachSort, string>;
  const { groups } = data;
  const phrase = reachPhrase(types);
  const reviewsTicked = types.includes("review");
  const groupName = (g: ReachGroup) => reachGroupLabel(g, types);
  /** The header's filters (spec F2): at most one, and the link of the active one clears it. */
  const clearHref = href(
    reachQueryString(params, {
      cby: null,
      grp: null,
      sub: null,
      // Only the order a cited-by filter brought goes with it; a chosen one stays.
      ...(params.cby && params.sort === params.cby ? { sort: "reach" as const } : {}),
      showReviews: false,
      ...(params.cby && params.peopleSort === params.cby ? { peopleSort: "beyond" as const } : {}),
    }),
  );
  const filtered = params.cby !== null || params.grp !== null;
  const showing = params.cby
    ? `papers cited by ${REACH_TYPE_NOUN[params.cby][1]}`
    : params.sub
      ? `papers ${reachSubLabel(params.sub, types)}`
      : params.grp
        ? `papers ${groupName(params.grp).toLowerCase()}`
        : null;
  // The split line under the headline (Paul, 2026-11-30): the reach group's
  // papers in two parts, counted from the query (`ReachData.subs`), each
  // opening its list (`reachLinks.subgroup`).
  const split = phrase && hasReachSplit(types);
  const subLink = (s: ReachSub, className: string, testId?: string) => (
    <Link
      href={href(links.subgroup(s))}
      aria-label={`${noun(data.subs[s], PAPERS)} ${reachSubLabel(s, types)}`}
      aria-current={params.sub === s ? "true" : undefined}
      className={className}
      data-testid={testId}
    >
      {data.subs[s].toLocaleString()}
    </Link>
  );
  const groupLink = (g: ReachGroup, n: number, className: string, testId?: string) => (
    <Link
      href={href(links.group(g))}
      aria-label={`${noun(n, PAPERS)} ${groupName(g).toLowerCase()}`}
      className={className}
      data-testid={testId}
    >
      {n.toLocaleString()}
    </Link>
  );
  // The reviews-only group folds into one bar at the end of the first group
  // (spec F3), on the list's last page, while no filter, search or
  // unfolding lists its papers.
  const lastPage = offset + REACH_PAGE_SIZE >= data.pubMatched;
  const folded =
    !filtered && !params.showAll && !params.showReviews && !params.q && reviewsTicked && groups.reviews > 0 && lastPage;
  // Show and Hide keep the reader where the groups meet (spec F3: paging
  // runs through the first group): Show opens the page the reviews-only
  // group starts on, Hide the first group's last page, where the bar is.
  const showReviewsHref = href(
    reachQueryString(params, { showReviews: true, page: Math.floor(groups.reach / REACH_PAGE_SIZE) + 1 }),
  );
  const hideReviewsHref = href(
    reachQueryString(params, { showReviews: false, page: Math.max(1, Math.ceil(groups.reach / REACH_PAGE_SIZE)) }),
  );
  const pubList: ReactNode[] = [];
  let prev: ReachGroup | null = null;
  for (const r of pubs) {
    const g = reachGroupOf(r, types);
    // A cited-by filter is one flat list; otherwise each group under its header.
    if (!params.cby && g !== prev) {
      pubList.push(
        <div
          key={`group-${g}`}
          className="bg-apollo-surface-2/50 border-apollo-border flex flex-wrap items-baseline justify-between gap-2 border-b px-4 pt-4 pb-2"
          data-testid={`${TEST}-group-${g}`}
        >
          <h3 className="m-0 flex items-center gap-2 text-[14.5px] font-semibold">
            <Swatch g={g} />
            {g === "reach" && params.sub ? capitalize(reachSubLabel(params.sub, types)) : groupName(g)}
          </h3>
          <span className="text-muted-foreground text-[13px]">
            {data.pubGroupsMatched && g !== "none" ? (
              // Under a search the header counts the group's matches: the same search narrowed to the group.
              <>
                <Link
                  href={href(reachQueryString(params, { grp: g, showReviews: false }))}
                  aria-label={`${noun(data.pubGroupsMatched[g], PAPERS)} matching the search, ${(g === "reach" && params.sub ? reachSubLabel(params.sub, types) : groupName(g)).toLowerCase()}`}
                  className={LINK}
                >
                  {data.pubGroupsMatched[g].toLocaleString()}
                </Link>{" "}
                matching {data.pubGroupsMatched[g] === 1 ? "paper" : "papers"}
              </>
            ) : g === "reach" && params.sub ? (
              <>
                {subLink(params.sub, LINK)} {data.subs[params.sub] === 1 ? "paper" : "papers"}
              </>
            ) : (
              <>
                {groupLink(g, groups[g], LINK)} {groups[g] === 1 ? "paper" : "papers"}
              </>
            )}
            {g === "reviews" && params.showReviews && !params.showAll && !filtered && !params.q && (
              <>
                {" · "}
                <Link href={hideReviewsHref} className={LINK}>
                  Hide
                </Link>
              </>
            )}
          </span>
        </div>,
      );
      prev = g;
    }
    pubList.push(
      <PubRowView
        key={r.pmid}
        r={r}
        types={types}
        hot={params.cby}
        hidden={hidden.has(r.pmid)}
        // Highest score first already (`loadPubAreas`); the sort is stable.
        areas={(r.areas ?? [])
          .map((a) => ({ ...a, href: href(links.area(a.id)), picked: params.areas.includes(a.id) }))
          .sort((a, b) => Number(b.picked) - Number(a.picked))}
        onePerson={params.people.length === 1 ? params.people[0] : null}
        docsHref={(t) => href(links.paperDocs(r.pmid, t))}
        endpoint={`/api/edit/reports/downstream-reach/paper-docs?${reachQueryString(params, {
          view: "documents",
          pmid: r.pmid,
          q: "",
          showAll: false,
          cby: null,
          showReviews: false,
        })}`}
      />,
    );
  }

  // Citing documents (spec G1): grouped by type in the type order, each
  // header with its count from the query; a cited-by filter is one flat
  // list. The systematic reviews fold into one bar at the end of the list,
  // on its last page, until unfolded (`rev=1`); `loadReach` leaves them out
  // of the listing meanwhile.
  const docTypes = data.docTypes;
  const docsFolded =
    view === "documents" &&
    docTypes !== null &&
    !params.cby &&
    !params.showReviews &&
    !params.q &&
    reviewsTicked &&
    types.some((t) => t !== "review") &&
    docTypes.review > 0 &&
    offset + REACH_PAGE_SIZE >= (data.docTotal ?? 0);
  const docsBeforeReviews = docTypes ? reachTotal(docTypes, types.filter((t) => t !== "review")) : 0;
  const docList: ReactNode[] = [];
  let prevType: ReachType | null = null;
  for (const d of docs) {
    if (!params.cby && docTypes && d.type !== prevType) {
      // Under a search the header counts the type's matches: the same search narrowed to the type.
      const hits = data.docTypesMatched?.[d.type] ?? null;
      const n = hits ?? docTypes[d.type];
      docList.push(
        <div
          key={`type-${d.type}`}
          className="bg-apollo-surface-2/50 border-apollo-border flex flex-wrap items-baseline justify-between gap-2 border-b px-4 pt-4 pb-2"
          data-testid={`${TEST}-doc-group-${d.type}`}
        >
          <h3 className="m-0 text-[14.5px] font-semibold">{REACH_TYPE_LABEL[d.type]}</h3>
          <span className="text-muted-foreground text-[13px]">
            <Link
              href={href(hits === null ? links.docType(d.type) : reachQueryString(params, { cby: d.type, showReviews: false }))}
              aria-label={`${reachTypeCount(d.type, n)}${hits === null ? "" : " matching the search"}, listed alone`}
              className={LINK}
            >
              {n.toLocaleString()}
            </Link>{" "}
            {hits === null ? "" : "matching "}
            {n === 1 ? "document" : "documents"}
            {d.type === "review" && params.showReviews && !params.q && types.some((t) => t !== "review") && (
              <>
                {" · "}
                <Link
                  href={href(
                    reachQueryString(params, {
                      showReviews: false,
                      page: Math.max(1, Math.ceil(docsBeforeReviews / REACH_PAGE_SIZE)),
                    }),
                  )}
                  className={LINK}
                >
                  Hide
                </Link>
              </>
            )}
          </span>
        </div>,
      );
      prevType = d.type;
    }
    const papersQuery = links.docPapers(d.docId);
    docList.push(
      <DocRowView
        key={`${d.level}:${d.docId}`}
        d={d}
        paperHref={(pmid) => href(links.paper(pmid))}
        papersHref={papersQuery === null ? null : href(papersQuery)}
      />,
    );
  }
  if (docsFolded && docTypes) {
    docList.push(
      <div
        key="reviews-fold"
        className="border-apollo-border mx-4 my-3.5 flex flex-wrap items-center justify-between gap-3 rounded-[10px] border px-3.5 py-3"
        data-testid={`${TEST}-doc-reviews-fold`}
      >
        <span>
          <Link
            href={href(links.docType("review"))}
            aria-label={`${reachTypeCount("review", docTypes.review)}, listed alone`}
            className="font-semibold hover:underline"
          >
            {reachTypeCount("review", docTypes.review)}
          </Link>
          <span className="text-muted-foreground"> · folded so the other types lead</span>
        </span>
        <Button asChild variant="outline" size="sm">
          <Link
            href={href(
              reachQueryString(params, { showReviews: true, page: Math.floor(docsBeforeReviews / REACH_PAGE_SIZE) + 1 }),
            )}
            data-testid={`${TEST}-doc-reviews-show`}
          >
            Show
          </Link>
        </Button>
      </div>,
    );
  }
  // The People tab's own counting rule, said on the tab: its rows count fewer
  // papers than the headline does unless Author position already narrows both.
  const rowPositions = peoplePositions(params) ?? [];
  const peopleRule = `Each row counts the papers the person is ${
    rowPositions.length === 1 ? (rowPositions[0] === "first" ? "first author" : "senior author") : "first or senior author"
  } of, and lists only people with at least ${MIN_REACH_PAPERS} of them cited downstream.${
    params.positions.length === 0 ? " The headline counts papers at any author position." : ""
  }`;
  // Sort by (spec G2): papers cited beyond reviews, the share, the ticked types in the type order, the name.
  const peopleSortOptions = Object.fromEntries(
    REACH_PEOPLE_SORT_ORDER
      .filter((k) => !(REACH_TYPES as readonly string[]).includes(k) || types.includes(k as ReachType))
      .map((k) => [k, REACH_PEOPLE_SORT_LABEL[k]]),
  ) as Record<ReachPeopleSort, string>;

  // What the download will cut or leave out, said beside the button. Its
  // Publications sheet is this listing with the reviews-only group unfolded.
  const downloadPubs = params.cby || params.grp || params.q || params.showAll ? data.pubMatched : data.pubTotal;
  // Counted only on the Citing documents tab; the other tabs hold an upper bound (`docsAtMost`). The sheet never folds the reviews.
  const downloadDocs =
    view !== "documents" || data.docsWithheld != null
      ? null
      : docSearch
        ? data.docTotal
        : cby
          ? (data.docTypes?.[cby] ?? null)
          : data.docAll;
  const downloadNotes = [
    downloadPubs > REACH_LIST_CAP
      ? `The Publications sheet lists the first ${REACH_LIST_CAP.toLocaleString()} of these ${downloadPubs.toLocaleString()} papers.`
      : null,
    docsTooWide(data.pubTotal)
      ? "The Citing documents sheet is not listed for a selection this wide."
      : downloadDocs !== null && downloadDocs > REACH_DOCS_CAP
        ? `The Citing documents sheet lists the first ${REACH_DOCS_CAP.toLocaleString()} of these ${downloadDocs.toLocaleString()} citing documents.`
        : // The other tabs hold an upper bound, not the count: said without a number of documents.
          data.docsAtMost !== null && data.docsAtMost > REACH_DOCS_CAP
          ? `The Citing documents sheet holds at most ${REACH_DOCS_CAP.toLocaleString()} rows, and this selection may have more.`
          : null,
  ].filter((x): x is string => x !== null);

  return {
    // Beside "All reports": the reports that read the same papers another way.
    related: related.length > 0 && (
      <span className="text-muted-foreground" data-testid={`${TEST}-related`}>
        <span aria-hidden>· </span>Related:{" "}
        {related.map((r, i) => (
          <Fragment key={r.key}>
            {i > 0 && ", "}
            {relatedLink(r)}
          </Fragment>
        ))}
      </span>
    ),
    // One About (Paul, 2026-11-30): the method, one entry per term (spec
    // Smaller fixes), rides the header's About drawer with the description, as
    // report 26 keeps one About; the bottom "How these numbers are counted"
    // is gone. The type entries are the cited-by filters' titles.
    about: (
      <AboutEntries
        testId={`${TEST}-how-counted`}
        entries={[
          ["Cited downstream", `${REACH_COUNTING_RULE} Every number opens the list of what it counts.`],
          ["Reach groups", REACH_GROUP_RULE],
          ...REACH_TYPE_ORDER.map((t): [string, ReactNode] => [REACH_TYPE_LABEL[t], REACH_TYPE_DEFINITION[t]]),
          ["Types", REACH_REVIEW_RULE],
          ["Authors' own work", REACH_OWN_WORK_RULE],
          ["People tab", REACH_PEOPLE_RULE],
          ["Stages", REACH_STAGE_RULE],
          // The T0 split (internal only): its entries, the known limit and the staff-use note.
          ...(params.substage
            ? ([
                ...T0_SUBSTAGES.map((s): [string, ReactNode] => [T0_SUBSTAGE_LABELS[s], T0_SUBSTAGE_DEFINITIONS[s]]),
                [THERAPY_LABEL, THERAPY_DEFINITION],
                ["Known limit of these labels", T0_SUBSTAGE_LIMIT],
                ["Staff use", T0_SUBSTAGE_INTERNAL_NOTE],
              ] as [string, ReactNode][])
            : []),
          ...(wider.length > 0
            ? [
                [
                  "Lower counts than other reports",
                  // Why the same unit counts fewer here than on reports 24 and 25
                  // (`DEFAULT_STAGES`, `REACH_PEOPLE_RULE`); the person type is the
                  // same on all three, and rides on the links.
                  <span key="defaults" data-not-a-count data-testid={`${TEST}-defaults-note`}>
                    This report starts from {DEFAULT_STAGES.join(" and ")} papers, and its People tab counts
                    a person&rsquo;s papers only where they are first or senior author. So its counts are lower than{" "}
                    {wider.map((r, i) => (
                      <Fragment key={r.key}>
                        {i > 0 && " and "}
                        {relatedLink(r)}
                      </Fragment>
                    ))}{" "}
                    for the same unit: {wider.length > 1 ? "those start" : "that report starts"} from every stage and any
                    author position.
                  </span>,
                ] as [string, ReactNode],
              ]
            : []),
          ["Sources", REACH_SOURCES.replace(/^Sources: /, "")],
        ]}
      />
    ),
    // The header's one sentence: what the report counts, whatever the filters.
    subtitle: <p data-testid={`${TEST}-subtitle`}>{REACH_DEFINITION}</p>,
    // The header's download ("Download", never "export"): the sheets, and in
    // amber what the file will cut or leave out, since it is then not what
    // the page counts.
    aside: (
      <ReportDownload
        // The open tab's search rides along, so the file is what is on screen (the Criteria sheet names it).
        href={`/api/edit/reports/downstream-reach?${reachQueryString(params, { showReviews: true })}`}
        testId={TEST}
        warn={downloadNotes.length > 0}
        note={
          <>
            Publications, Citing documents, People and Criteria sheets
            {downloadNotes.length > 0 && (
              <>
                {" · "}
                <span data-testid={`${TEST}-download-warning`}>{downloadNotes.join(" ")}</span>
              </>
            )}
          </>
        }
      />
    ),
    main: (
      <ReportLayout rail={rail} railScrollsWithPage>
        <div className="flex min-w-0 flex-col gap-4 text-sm">
          <div className="lg:hidden">
            <FiltersSheet
              activeCount={reachActiveFilters(params)}
              testId={`${TEST}-filters-sheet-trigger`}
              rememberKey={REACH_SHEET_OPEN_KEY}
            >
              {rail}
            </FiltersSheet>
          </div>
          {/* The filter chips (spec F2, report 26's standard): the filters that narrow, each removable. */}
          <FilterChips chips={scope} testId={`${TEST}-scope-line`} />
          {/* The headline (spec F2): the first reach group's share, every number a link to its list.
              The baseline, too-young and by-year counts are of other selections than the page's:
              each opens its papers in the side panel, not by rewriting the page's filters. */}
          <CountPanelProvider query={reachQueryString(params)} articles={{}}>
          <section className="flex flex-col gap-2" aria-label="Headline" data-testid={`${TEST}-headline`}>
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              {phrase ? (
                <Link
                  href={href(links.group("reach"))}
                  aria-label={`${reachShare(groups.reach, data.scopeTotal)}: ${noun(groups.reach, PAPERS)} ${groupName("reach").toLowerCase()}`}
                  className={cn(LINK, BIG)}
                  data-testid={`${TEST}-rate`}
                >
                  {reachShare(groups.reach, data.scopeTotal)}
                </Link>
              ) : (
                <span className={cn(BIG, "text-muted-foreground")} data-testid={`${TEST}-rate`}>
                  –
                </span>
              )}
              <p className="m-0 text-[15.5px]" data-testid={`${TEST}-rate-text`}>
                {phrase ? (
                  <>
                    of{" "}
                    <Link
                      href={href(links.scope())}
                      aria-label={`${noun(data.scopeTotal, PAPERS)} in scope, cited or not`}
                      className={LINK}
                      data-testid={`${TEST}-scope-total`}
                    >
                      {data.scopeTotal.toLocaleString()}
                    </Link>{" "}
                    papers were cited by {phrase}
                  </>
                ) : (
                  "Check a citing type other than systematic reviews to see a rate"
                )}
              </p>
            </div>
            {split && (
              <p className="m-0 text-[13.5px]" data-testid={`${TEST}-split`}>
                {groupLink("reach", groups.reach, LINK, `${TEST}-reach-count`)} {groups.reach === 1 ? "paper" : "papers"}{" "}
                {groupName("reach").toLowerCase()}: {subLink("gtp", LINK, `${TEST}-split-gtp`)}{" "}
                {reachSubLabel("gtp", types).replace(/^cited /, "")} ·{" "}
                {subLink("clinical", LINK, `${TEST}-split-clinical`)}{" "}
                {reachSubLabel("clinical", types).replace(/^cited /, "")}
              </p>
            )}
            <p className="text-muted-foreground m-0 text-[13px] empty:hidden" data-testid={`${TEST}-rate-sub`}>
              {[
                // With the split line, its first number is the group's count.
                phrase && !split ? (
                  <Fragment key="reach">
                    {groupLink("reach", groups.reach, LINK, `${TEST}-reach-count`)} {groups.reach === 1 ? "paper" : "papers"}{" "}
                    {groupName("reach").toLowerCase()}
                  </Fragment>
                ) : null,
                phrase && baseline ? (
                  <span key="baseline" data-testid={`${TEST}-baseline`}>
                    {reachBaselineLabel(params)}: <strong className="text-foreground">{reachShare(baseline.reach, baseline.scope)}</strong> (
                    {panelCount(
                      "baseline-reach",
                      baseline.reach,
                      baselineLinks.group("reach"),
                      `${reachBaselineLabel(params)}: papers ${groupName("reach").toLowerCase()}`,
                      `${noun(baseline.reach, PAPERS)} ${groupName("reach").toLowerCase()}, any research area or unit`,
                    )}{" "}
                    of{" "}
                    {panelCount(
                      "baseline-scope",
                      baseline.scope,
                      baselineLinks.scope(),
                      `${reachBaselineLabel(params)}: papers in scope`,
                      `${noun(baseline.scope, PAPERS)} in scope, any research area or unit`,
                    )}
                    )
                  </span>
                ) : null,
                reviewsTicked ? (
                  <Fragment key="reviews">
                    {groupLink("reviews", groups.reviews, LINK, `${TEST}-reviews-count`)}{" "}
                    {phrase ? "more " : ""}{groupName("reviews").toLowerCase()}
                  </Fragment>
                ) : null,
              ]
                .filter(Boolean)
                .map((x, i) => (
                  <Fragment key={i}>
                    {i > 0 && " · "}
                    {x}
                  </Fragment>
                ))}
            </p>
            {young && data.young !== null && data.young > 0 && (
              <p className="m-0 text-[13px]" data-testid={`${TEST}-young`}>
                {panelCount(
                  "young",
                  data.young,
                  reachLinks(young).scope(),
                  `Papers published after ${reachWindowCutoff(params)}: too young for the ${params.window}-year window`,
                  `${noun(data.young, PAPERS)} too young for the window, not counted`,
                )}{" "}
                {data.young === 1 ? "paper" : "papers"} published after{" "}
                <span data-not-a-count>{reachWindowCutoff(params)}</span> {data.young === 1 ? "is" : "are"} not counted: too
                young for the <span data-not-a-count>{params.window}</span>-year window.
              </p>
            )}
            {/* The reach bar (spec F2): every paper in scope, in its one group. */}
            <div
              role="img"
              aria-label={(["reach", "reviews", "none"] as const).map((g) => `${reachGroupShort(g, types)}: ${groups[g].toLocaleString()}`).join(", ")}
              className="bg-apollo-surface-2 mt-1 flex h-4 gap-0.5 overflow-hidden rounded"
              data-testid={`${TEST}-bar`}
            >
              {(["reach", "reviews"] as const).map((g) =>
                groups[g] > 0 ? (
                  <span
                    key={g}
                    className={cn("block h-full", GROUP_FILL[g])}
                    style={{ width: `${(groups[g] / Math.max(1, data.scopeTotal)) * 100}%` }}
                  />
                ) : null,
              )}
            </div>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter Publications by reach group" data-testid={`${TEST}-legend`}>
              {(["reach", "reviews", "none"] as const)
                .filter((g) => g !== "reviews" || reviewsTicked)
                .map((g) => {
                  // With a split-line part on, the list is a part of the reach
                  // group, not all of it: the reach item widens to the whole
                  // group rather than claiming to show it (and clearing it).
                  const on = params.grp === g && !(g === "reach" && params.sub !== null);
                  return (
                    <Link
                      key={g}
                      href={on ? clearHref : href(links.group(g))}
                      aria-current={on ? "true" : undefined}
                      aria-label={`${on ? "Showing" : "Show"} the ${noun(groups[g], PAPERS)} ${groupName(g).toLowerCase()}`}
                      className={cn(
                        "group/legend flex items-center gap-1.5 rounded-[7px] border px-2 py-1 text-[13px]",
                        on ? "border-apollo-slate bg-background text-foreground" : "text-muted-foreground hover:border-apollo-border border-transparent",
                      )}
                      data-testid={`${TEST}-legend-${g}`}
                    >
                      <Swatch g={g} />
                      {reachGroupShort(g, types)}{" "}
                      <b className="text-apollo-slate font-semibold tabular-nums group-hover/legend:underline">
                        {groups[g].toLocaleString()}
                      </b>
                    </Link>
                  );
                })}
            </div>
            <div className="flex flex-wrap items-center gap-2.5" role="group" aria-label={`Filter ${view === "documents" ? "Citing documents" : view === "people" ? "People" : "Publications"} by citing type`} data-testid={`${TEST}-cited-by`}>
              {/* The pills count a different thing on each tab, so the row says which. */}
              <span className="text-muted-foreground text-[13px]" data-testid={`${TEST}-cited-by-label`}>
                {view === "documents" ? "Citing documents" : view === "people" ? "People with papers cited by" : "Papers cited by"}
              </span>
              {REACH_TYPE_ORDER.filter((t) => types.includes(t)).map((t) => {
                const on = params.cby === t;
                // The count of the list the filter opens on this tab: that
                // type's documents, the people with a paper it cites, or the
                // papers it cites. None while the documents are withheld.
                const n =
                  view === "documents"
                    ? (data.docTypes?.[t] ?? null)
                    : view === "people"
                      ? (data.peopleByType?.[t] ?? null)
                      : data.typePapers[t];
                const what =
                  n === null
                    ? null
                    : view === "documents"
                      ? reachTypeCount(t, n)
                      : view === "people"
                        ? noun(n, ["person", "people"])
                        : noun(n, PAPERS);
                return (
                  <Link
                    key={t}
                    href={on ? clearHref : href(links.citedByHere(t))}
                    aria-current={on ? "true" : undefined}
                    aria-label={
                      view === "documents"
                        ? `${on ? "Showing" : "Show"} ${REACH_TYPE_NOUN[t][1]} only${what ? ` (${what})` : ""}`
                        : view === "people"
                          ? `${on ? "Showing" : "Show"} people with papers ${REACH_TYPE_CITED[t]}${what ? ` (${what})` : ""}`
                          : `${on ? "Showing" : "Show"} the ${what} ${REACH_TYPE_CITED[t]}`
                    }
                    title={REACH_TYPE_DEFINITION[t]}
                    className={cn(
                      "inline-flex min-h-8 items-center rounded-full border px-3 py-1 text-[13px]",
                      on ? "bg-apollo-slate border-apollo-slate text-white" : "border-apollo-border bg-background hover:border-apollo-slate",
                    )}
                    data-testid={`${TEST}-cited-by-${t}`}
                  >
                    {REACH_TYPE_NOUN[t][1]}
                    {n !== null && (
                      <b className={cn("ml-1 font-semibold tabular-nums", on ? "text-white" : "text-apollo-slate")}>{n.toLocaleString()}</b>
                    )}
                  </Link>
                );
              })}
            </div>
            {data.byYear && data.byYear.length > 1 && (
              <details className="text-muted-foreground text-[13px]" data-testid={`${TEST}-strip`}>
                <summary className="w-fit cursor-pointer">By publication year</summary>
                <div className="mt-2.5 ml-1 grid grid-cols-[44px_minmax(0,260px)_auto] items-center gap-x-2.5 gap-y-1">
                  {data.byYear.map((y) => {
                    const yearLinks = reachLinks({ ...params, from: y.year, to: y.year });
                    const width = (n: number) => `${(n / Math.max(1, y.scope)) * 100}%`;
                    return (
                      <Fragment key={y.year}>
                        <span className="text-foreground font-medium" data-not-a-count>
                          {y.year}
                        </span>
                        <span className="bg-apollo-surface-2 flex h-2 overflow-hidden rounded-[3px]" aria-hidden>
                          <span className={cn("block h-full", GROUP_FILL.reach)} style={{ width: width(y.reach) }} />
                          <span className={cn("block h-full", GROUP_FILL.reviews)} style={{ width: width(y.reviews) }} />
                        </span>
                        <span className="tabular-nums">
                          {reachShare(y.reach, y.scope)} (
                          {panelCount(
                            `year-${y.year}-reach`,
                            y.reach,
                            yearLinks.group("reach"),
                            `${y.year}: papers ${groupName("reach").toLowerCase()}`,
                            `${noun(y.reach, PAPERS)} from ${y.year} ${groupName("reach").toLowerCase()}`,
                          )}{" "}
                          of{" "}
                          {panelCount(
                            `year-${y.year}-scope`,
                            y.scope,
                            yearLinks.scope(),
                            `${y.year}: papers in scope`,
                            `${noun(y.scope, PAPERS)} from ${y.year} in scope`,
                          )}
                          )
                          {reviewsTicked && y.reviews > 0 && (
                            <>
                              {" · "}
                              {panelCount(
                                `year-${y.year}-reviews`,
                                y.reviews,
                                yearLinks.group("reviews"),
                                `${y.year}: papers ${groupName("reviews").toLowerCase()}`,
                                `${noun(y.reviews, PAPERS)} from ${y.year} ${groupName("reviews").toLowerCase()}`,
                              )}{" "}
                              {groupName("reviews").toLowerCase()}
                            </>
                          )}
                        </span>
                      </Fragment>
                    );
                  })}
                </div>
                {(data.byYearTotal ?? 0) > data.byYear.length && (
                  <p className="text-muted-foreground m-0 mt-2 ml-1 text-[12.5px]" data-testid={`${TEST}-strip-note`}>
                    Shows the most recent <span data-not-a-count>{REACH_STRIP_YEARS}</span> years of the selection.
                  </p>
                )}
              </details>
            )}
          </section>
          </CountPanelProvider>
          <StatTabs
            panelId={`${TEST}-panel`}
            tabs={[
              tab("publications", "Publications", tabCount.publications),
              tab("documents", "Citing documents", tabCount.documents),
              tab("people", "People", tabCount.people),
            ]}
          />
          <ReportCard id={`${TEST}-panel`} role="tabpanel" aria-labelledby={`${TEST}-panel-tab-${view}`} className="overflow-hidden p-0 sm:p-0">
            {view === "publications" ? (
              <PublicationModalProvider>
                {params.showAll ? (
                  <p className="text-muted-foreground px-4 py-3 text-[13px]" data-testid={`${TEST}-show-all`}>
                    Every paper in scope: those cited downstream first, in the order chosen, then those not
                    cited, newest first.{" "}
                    <Link href={href(links.cited())} className={LINK} data-testid={`${TEST}-uncited-toggle`}>
                      Hide papers not cited downstream
                    </Link>
                  </p>
                ) : params.grp === "none" ? (
                  <p className="text-muted-foreground px-4 py-3 text-[13px]" data-testid={`${TEST}-showing`}>
                    Showing {showing}, newest first ·{" "}
                    <Link href={clearHref} className={LINK}>
                      Clear
                    </Link>
                  </p>
                ) : (
                  toolbar(
                    { q: "", sort: "reach" },
                    <>
                      <SearchField label="Search title, PMID or author" placeholder="e.g. 12345678" value={params.q} />
                      <SortSelect<ReachSort> name="sort" value={params.sort} options={sortOptions} />
                      {showing ? (
                        <p className="text-muted-foreground m-0 ml-auto self-center text-[13px]" data-testid={`${TEST}-showing`}>
                          Showing {showing} ·{" "}
                          <Link href={clearHref} className={LINK}>
                            Clear
                          </Link>
                        </p>
                      ) : (
                        // The toggle lists every paper in scope, those not cited after the
                        // cited ones; its count opens the papers not cited alone.
                        groups.none > 0 && (
                          <span className="ml-auto self-center text-[13px]">
                            <Link
                              href={href(links.scope())}
                              className={LINK}
                              aria-label="Show papers not cited downstream, after those cited"
                              data-testid={`${TEST}-uncited-toggle`}
                            >
                              Show papers not cited downstream
                            </Link>{" "}
                            (
                            <Link
                              href={href(links.group("none"))}
                              className={LINK}
                              aria-label={`${noun(groups.none, PAPERS)} not cited downstream`}
                              data-testid={`${TEST}-uncited-count`}
                            >
                              {groups.none.toLocaleString()}
                            </Link>
                            )
                          </span>
                        )
                      )}
                    </>,
                  )
                )}
                <div data-testid={`${TEST}-publications`}>
                  {pubList}
                  {folded && (
                    <div
                      className="border-apollo-border mx-4 my-3.5 flex flex-wrap items-center justify-between gap-3 rounded-[10px] border px-3.5 py-3"
                      data-testid={`${TEST}-reviews-fold`}
                    >
                      <span>
                        <Link
                          href={href(links.group("reviews"))}
                          aria-label={`${noun(groups.reviews, PAPERS)} ${groupName("reviews").toLowerCase()}`}
                          className="font-semibold hover:underline"
                        >
                          {noun(groups.reviews, PAPERS)} {groupName("reviews").toLowerCase()}
                        </Link>
                        <span className="text-muted-foreground">
                          {" · "}
                          <span>{reachShare(groups.reviews, data.pubTotal)}</span> of the{" "}
                          <Link href={href(links.cited())} aria-label={`${noun(data.pubTotal, PAPERS)} cited downstream`} className={LINK}>
                            {data.pubTotal.toLocaleString()}
                          </Link>
                        </span>
                      </span>
                      <Button asChild variant="outline" size="sm">
                        <Link href={showReviewsHref} data-testid={`${TEST}-reviews-show`}>
                          Show
                        </Link>
                      </Button>
                    </div>
                  )}
                </div>
                {data.pubMatched === 0 && !folded && (
                  <p className="text-muted-foreground px-4 pt-3 text-[13px]">
                    {params.q
                      ? `No papers match the search “${params.q}”.`
                      : "No papers match. Try another stage or citing type, or widen the years."}
                  </p>
                )}
                {pager(data.pubMatched)}
              </PublicationModalProvider>
            ) : view === "documents" && data.docsWithheld != null ? (
              <p className="text-muted-foreground px-4 py-3 text-[13px]" data-testid={`${TEST}-docs-too-wide`}>
                This selection is too wide to list citing documents. It covers{" "}
                <Link
                  href={href(links.cited())}
                  aria-label={`${noun(data.docsWithheld, PAPERS)} cited downstream in this selection`}
                  className={LINK}
                >
                  {data.docsWithheld.toLocaleString()}
                </Link>{" "}
                cited papers, and citing documents are listed for at most{" "}
                {REACH_DOCS_PAPER_CEILING.toLocaleString()}. {REACH_DOCS_NARROW_HINT}
              </p>
            ) : view === "documents" ? (
              <>
                {toolbar(
                  { q: "", docSort: "papers" },
                  <>
                    <SearchField label="Search title or ID" placeholder="e.g. NCT01234567" value={params.q} />
                    <SortSelect<ReachDocSort> name="dsort" value={params.docSort} options={REACH_DOC_SORT_LABEL} />
                    {params.cby && (
                      <p className="text-muted-foreground m-0 ml-auto self-center text-[13px]" data-testid={`${TEST}-showing`}>
                        Showing {REACH_TYPE_NOUN[params.cby][1]} only ·{" "}
                        <Link href={clearHref} className={LINK}>
                          Clear
                        </Link>
                      </p>
                    )}
                  </>,
                )}
                <div data-testid={`${TEST}-documents`}>{docList}</div>
                {data.docTotal === 0 && !docsFolded && (
                  <p className="text-muted-foreground px-4 pt-3 text-[13px]">
                    {params.q
                      ? `No citing documents match the search “${params.q}”.`
                      : "No citing documents match. Try another stage or citing type, or widen the years."}
                  </p>
                )}
                {pager(data.docTotal ?? 0)}
              </>
            ) : (
              <>
                {toolbar(
                  { q: "", peopleSort: "beyond" },
                  <>
                    <SearchField label="Search name or CWID" placeholder="e.g. a name" value={params.q} />
                    <SortSelect<ReachPeopleSort> name="psort" value={params.peopleSort} options={peopleSortOptions} />
                    {params.cby && (
                      <p className="text-muted-foreground m-0 ml-auto self-center text-[13px]" data-testid={`${TEST}-showing`}>
                        Showing people with papers {REACH_TYPE_CITED[params.cby]} ·{" "}
                        <Link href={clearHref} className={LINK}>
                          Clear
                        </Link>
                      </p>
                    )}
                  </>,
                )}
                <p className="text-muted-foreground m-0 px-4 pb-3 text-[13px]" data-testid={`${TEST}-people-rule`} data-not-a-count>
                  {peopleRule}
                </p>
                <div data-testid={`${TEST}-people`}>
                  {people.map((r) => (
                    <PersonRowView
                      key={r.cwid}
                      r={r}
                      types={types}
                      hot={params.cby}
                      bibliometrics={bibliometrics(r.cwid)}
                      footer={personFooter}
                      links={links}
                      href={href}
                    />
                  ))}
                </div>
                {(data.people ?? []).length === 0 && (
                  <p className="text-muted-foreground px-4 pt-3 text-[13px]">
                    {params.q
                      ? `No people match the search “${params.q}”.`
                      : params.cby
                        ? `No one listed has a first- or senior-author paper ${REACH_TYPE_CITED[params.cby]}.`
                        : `No one has ${MIN_REACH_PAPERS} or more first- or senior-author papers cited downstream for this combination.`}
                  </p>
                )}
                {pager((data.people ?? []).length)}
              </>
            )}
          </ReportCard>
        </div>
      </ReportLayout>
    ),
  };
}
