/**
 * Report 27 — "Downstream reach" body. Report 24's page with nothing new
 * drawn: its shell (`ReportLayout`, `CitationRail`, `FilterChips`,
 * `ReportCard`), tabs (`ReportTab`), tables (`TH` / `TD`), pager and export
 * button, the shared headline numbers (`ReportStats`), the neutral stage
 * tag (report 26's coloured `StageTag`) and the public publication modal.
 *
 * THE RULE (plan, "The rule this plan is built on"): no number without a link
 * to the paged list of exactly the records it counts.
 *   - Tiles and tab counts link to the Publications view under the query
 *     string they were counted with.
 *   - A Publications cell opens the publication modal at the section listing
 *     that type when the modal lists exactly those documents
 *     (`modalListsExactly`); otherwise it links to the Citing documents view
 *     filtered to the paper and type.
 *   - A Citing documents row's count links to the Publications view filtered
 *     to that document; a People count to the Publications view filtered to
 *     that person (first or senior author) and type.
 *   - The rail shows no counts beside its options, and a tab that was not
 *     loaded carries no count. The People tab counts everyone listed, whatever
 *     the search, because its link drops the search.
 *   - A selection too wide to list its citing documents (`docsWithheld`) shows
 *     a message in place of the list, and no count of citing documents: not on
 *     the tab, and no pager. The one number in the message, the cited papers,
 *     links to the Publications view that lists them.
 *   - Every count's link is named for what it opens (`aria-label`), not by
 *     its digits alone.
 *   - The Connections view (`downstream-reach-connections.tsx`) needs one
 *     scholar; its tab carries no count, and is loaded only when open.
 *
 * Filters, search, sort, tab and page are the URL. Parser, access scope,
 * loaders, chips and the workbook live in `lib/edit/downstream-reach-report.ts`;
 * the download route (`/api/edit/reports/downstream-reach`) takes the same
 * query string.
 */
import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Download, Info } from "lucide-react";

import { FiltersSheet } from "@/components/edit/filters-sheet";
import {
  AuthorPills,
  CitationRail,
  ExternalLink,
  LINK,
  Pager,
  PersonCell,
  personCardFooter,
  PubMeta,
  ReportTab,
  SearchField,
  SELECT,
  SortSelect,
  summarize,
  TD,
  TH,
  Toolbar,
  toSearchParams,
  type PersonFooter,
} from "@/components/edit/reports/citation-report-parts";
import { AtLeastOneChecklist, ModalCount, PaperTitle } from "@/components/edit/reports/downstream-reach-client";
import {
  ConnectionsPanel,
  connectionsPageCwids,
  loadConnectionsPage,
} from "@/components/edit/reports/downstream-reach-connections";
import { FilterChips, RailSection, ReportCard, ReportLayout } from "@/components/edit/reports/report-ui";
import { PubTitle } from "@/components/publication/pub-html";
import { PublicationModalProvider } from "@/components/publication/publication-modal";
import { StageTag } from "@/components/edit/reports/translational-portfolio-body";
import { Button } from "@/components/ui/button";
import { HoverTooltip } from "@/components/ui/hover-tooltip";
import { loadDataQualityFacets, type DataQualityFacets } from "@/lib/api/data-quality";
import { db } from "@/lib/db";
import { NO_STAGE_LABEL } from "@/lib/edit/article-count-report";
import { bibliometricsHref, loadBibliometricsAccess } from "@/lib/edit/bibliometrics-access";
import {
  docsTooWide,
  isDownstreamReachReportEnabled,
  isReachDefault,
  loadModalCounts,
  loadModalHidden,
  loadReach,
  loadReachAreas,
  loadReachBaseline,
  MIN_REACH_PAPERS,
  MODAL_SECTION,
  modalGroupsOn,
  modalListsExactly,
  parseReachParams,
  REACH_COUNTING_RULE,
  REACH_OWN_WORK_RULE,
  REACH_PEOPLE_RULE,
  REACH_STAGE_RULE,
  REACH_DEFINITION,
  REACH_DOC_SORT_LABEL,
  REACH_DOCS_NARROW_HINT,
  REACH_DOCS_PAPER_CEILING,
  REACH_LIST_CAP,
  REACH_PAGE_SIZE,
  REACH_REVIEW_RULE,
  REACH_SORT_LABEL,
  REACH_SOURCES,
  REACH_TYPE_CITED,
  REACH_TYPE_DEFINITION,
  REACH_TYPE_LABEL,
  REACH_TYPES,
  REACH_WINDOWS,
  reachBaselineLabel,
  reachBaselineParams,
  reachChips,
  reachShare,
  reachWindowCutoff,
  reachWindowLabel,
  reachYoungParams,
  reachTotal,
  reachLinks,
  reachQueryString,
  resolveReachParams,
  STAGE_ANY,
  STAGE_KEYS,
  stageKeyLabel,
  tickedTypes,
  withReachDocDetails,
  withReachPublicationDetails,
  type ModalCounts,
  type ReachDocRow,
  type ReachNotable,
  type ReachDocSort,
  type ReachParams,
  type ReachPersonRow,
  type ReachPubRow,
  type ReachSort,
  type ReachType,
} from "@/lib/edit/downstream-reach-report";
import { unitLabels } from "@/lib/edit/person-filter";
import { loadPersonNames, UNKNOWN_PERSON } from "@/lib/edit/policy-citations-report";
import type { AdminReportProps, ReportRender } from "@/lib/edit/report-registry";
import { cn, htmlToPlainText } from "@/lib/utils";

/** A headline figure: big, and a link like every count in the tables. */
const BIG = "text-[40px] leading-none font-bold tracking-[-0.02em] tabular-nums";
const RAIL_LEGEND = "mb-1.5 p-0 text-[13px] font-medium";
const TEST = "downstream-reach";

/** One paper, one citing document, and so on: the noun a count's link names. */
const TYPE_NOUN: Record<ReachType, [string, string]> = {
  clinical: ["clinical study", "clinical studies"],
  trial: ["registered trial", "registered trials"],
  policy: ["guideline or policy document", "guideline and policy documents"],
  review: ["systematic review", "systematic reviews"],
  patent: ["invention", "inventions"],
};
const noun = (n: number, [one, many]: [string, string]) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const PAPERS: [string, string] = ["paper", "papers"];
const PUBLICATIONS: [string, string] = ["publication", "publications"];

/** A zero: a dash, with the number for a screen reader (report 24's cell). */
function Dash() {
  return (
    <span className="text-muted-foreground/70">
      <span aria-hidden>–</span>
      <span className="sr-only">0</span>
    </span>
  );
}

type RailProps = {
  basePath: string;
  params: ReachParams;
  facets: DataQualityFacets;
  labels: ReadonlyMap<string, string>;
  areas: { id: string; label: string }[];
  /** A name for every ticked person (`loadPersonNames`). */
  names: ReadonlyMap<string, string>;
  resetHref: string | null;
};

function Rail({ basePath, params, facets, labels, areas, names, resetHref }: RailProps) {
  return (
    <CitationRail
      basePath={basePath}
      testId={TEST}
      params={params}
      facets={facets}
      labels={labels}
      resetHref={resetHref}
      counts={false}
      hidden={
        <>
          <input type="hidden" name="view" value={params.view} />
          <input type="hidden" name="sort" value={params.sort} />
          {params.asc && <input type="hidden" name="order" value="asc" />}
          <input type="hidden" name="dsort" value={params.docSort} />
          {params.q && <input type="hidden" name="q" value={params.q} />}
          {params.pmid && <input type="hidden" name="pmid" value={params.pmid} />}
          {params.docs.map((d) => (
            <input key={d} type="hidden" name="doc" value={d} />
          ))}
          {params.showAll && <input type="hidden" name="show" value="all" />}
          {params.view === "connections" && params.with && (
            <>
              <input type="hidden" name="with" value={params.with} />
              <input type="hidden" name="dir" value={params.dir} />
            </>
          )}
          {/* The form was submitted: no stage ticked (no JS) then means every stage. */}
          <input type="hidden" name="stage" value={STAGE_ANY} />
          {/* Sent always; the ticked box below adds "out", which wins. */}
          <input type="hidden" name="own" value="in" />
        </>
      }
      citing={{
        title: "Downstream citations",
        help: "Which citing documents are counted, and which papers they are counted for.",
        children: (
          <>
            <fieldset className="m-0 border-0 px-[18px] pt-0 pb-3" data-testid={`${TEST}-ctype`}>
              <legend className={RAIL_LEGEND}>Citing type</legend>
              <AtLeastOneChecklist
                name="ctype"
                options={REACH_TYPES.map((t) => ({ value: t, label: REACH_TYPE_LABEL[t] }))}
                selected={tickedTypes(params)}
              />
              <label className="border-apollo-rail-border mt-3 flex cursor-pointer items-center gap-2 border-t pt-2.5 text-sm">
                <input
                  type="checkbox"
                  name="own"
                  value="out"
                  defaultChecked={!params.includeOwn}
                  className="accent-apollo-maroon size-4"
                  data-testid={`${TEST}-own`}
                />
                Leave out the authors&rsquo; own work
              </label>
            </fieldset>
            <fieldset className="m-0 border-0 px-[18px] pt-0 pb-3">
              <legend className={RAIL_LEGEND}>Citation window</legend>
              <select
                name="win"
                defaultValue={params.window ?? ""}
                aria-label="Citation window"
                className={SELECT}
                data-testid={`${TEST}-window`}
              >
                <option value="">Any time</option>
                {REACH_WINDOWS.map((w) => (
                  <option key={w} value={w}>
                    {reachWindowLabel(w)} of publication
                  </option>
                ))}
              </select>
            </fieldset>
            <fieldset className="m-0 border-0 px-[18px] pt-0 pb-3" data-testid={`${TEST}-stage`}>
              <legend className={RAIL_LEGEND}>Stage of the cited paper</legend>
              <AtLeastOneChecklist
                name="stage"
                options={STAGE_KEYS.map((k) => ({ value: k, label: stageKeyLabel(k) }))}
                selected={params.stages.length > 0 ? params.stages : STAGE_KEYS}
              />
            </fieldset>
            <RailSection
              label="Research area"
              summary={summarize(params.area ? [areas.find((a) => a.id === params.area)?.label ?? params.area] : [])}
              testId={`${TEST}-area`}
            >
              <select name="area" defaultValue={params.area ?? ""} aria-label="Research area" className={SELECT}>
                <option value="">Any</option>
                {areas.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
              </select>
            </RailSection>
          </>
        ),
      }}
      personOptions={params.people.map((c) => ({ value: c, label: names.get(c) ?? UNKNOWN_PERSON }))}
      personNote="Pick a person from the People tab, or from an author's card on a paper."
      personSearch={false}
    />
  );
}

/** The row's most notable citing document (spec C), then "+N more" for the
 *  rest of what the row counts, which opens them all. */
function NotableLine({ doc, more, moreHref }: { doc: ReachNotable; more: number; moreHref: string }) {
  const parts = [doc.id, doc.facts, doc.type === "trial" ? null : doc.year].filter((x) => x !== null && x !== "");
  const title = htmlToPlainText(doc.title, Number.POSITIVE_INFINITY);
  return (
    // `w-0 min-w-full`: the line fills the cell but adds nothing to its width, so a long
    // unwrapped title never stretches the column (staging: a 2,169 px table in a 956 px card).
    <div className="mt-1.5 flex w-0 min-w-full items-baseline gap-1.5 text-[13px]" data-testid={`${TEST}-notable`}>
      <span className="bg-apollo-surface-2 shrink-0 rounded px-1.5 py-px text-xs font-medium">{doc.kind}</span>
      {parts.map((x) => (
        <span key={String(x)} className="text-muted-foreground shrink-0">
          {x} ·
        </span>
      ))}
      <ExternalLink href={doc.url} className="min-w-0 truncate" title={title}>
        {title}
      </ExternalLink>
      {more > 0 && (
        <Link
          href={moreHref}
          aria-label={`${noun(more, ["more citing document", "more citing documents"])} of this paper`}
          className={cn(LINK, "shrink-0")}
        >
          +{more.toLocaleString()} more
        </Link>
      )}
    </div>
  );
}

/** A count column's header (spec B3): a link that sorts by it, highest first,
 *  and lowest first on the next click; `aria-sort` says which. Plain text when
 *  the list does not sort (every publication in scope, newest first). */
function SortTH({
  label,
  sort,
  current,
  sortHref,
  className,
  help,
}: {
  label: string;
  sort: "cited" | ReachType;
  current: { sort: ReachSort; asc: boolean } | null;
  sortHref: (sort: ReachSort, asc: boolean) => string;
  className?: string;
  /** The type's one-line definition, behind an info button (spec Smaller fixes). */
  help?: string;
}) {
  const on = current?.sort === sort;
  const asc = on && current!.asc;
  return (
    <th
      className={cn(TH, "text-right whitespace-normal", className)}
      aria-sort={current === null ? undefined : on ? (asc ? "ascending" : "descending") : "none"}
    >
      {current === null ? (
        label
      ) : (
        <Link href={sortHref(sort, on && !asc)} className="hover:underline" data-testid={`${TEST}-sort-${sort}`}>
          {label}
          <span aria-hidden className={cn("ml-1", on ? "" : "invisible")}>
            {asc ? "▲" : "▼"}
          </span>
        </Link>
      )}
      {help && (
        <HoverTooltip text={help} wide>
          <button type="button" aria-label={`What ${label} counts: ${help}`} className="text-muted-foreground ml-1 align-middle">
            <Info className="inline size-3.5" aria-hidden />
          </button>
        </HoverTooltip>
      )}
    </th>
  );
}

function PublicationTable({
  pubs,
  types,
  modal,
  hidden,
  on,
  docsHref,
  footer,
  sorted,
  sortHref,
  match,
}: {
  pubs: ReachPubRow[];
  types: readonly ReachType[];
  /** What the publication modal would list, per PMID (`loadModalCounts`). */
  modal: ReadonlyMap<string, ModalCounts>;
  /** Papers the modal will not open (`loadModalHidden`). */
  hidden: ReadonlySet<string>;
  on: Record<ReachType, boolean>;
  /** The Citing documents view filtered to one paper and type (null: every ticked type). */
  docsHref: (pmid: string, type: ReachType | null) => string;
  footer: PersonFooter;
  /** The current order; null when the list does not sort. */
  sorted: { sort: ReachSort; asc: boolean } | null;
  sortHref: (sort: ReachSort, asc: boolean) => string;
  /** Authors who put the paper in scope (the person-type filter), if one is set. */
  match?: (a: ReachPubRow["authors"][number]) => boolean;
}) {
  return (
    <div className="overflow-x-auto">
      {/* Fixed layout: the count columns keep their width and the paper takes the rest. */}
      <table className="w-full min-w-[860px] table-fixed border-collapse text-sm tabular-nums" data-testid={`${TEST}-publications`}>
        <thead>
          <tr className="bg-apollo-surface-2 text-left">
            <th className={TH}>Publication</th>
            <SortTH label="Total" sort="cited" current={sorted} sortHref={sortHref} className="w-[84px] font-semibold" />
            {types.map((t) => (
              <SortTH
                key={t}
                label={REACH_TYPE_LABEL[t]}
                sort={t}
                current={sorted}
                sortHref={sortHref}
                help={REACH_TYPE_DEFINITION[t]}
                className="w-[84px]"
              />
            ))}
          </tr>
        </thead>
        <tbody>
          {pubs.map((r) => (
            <tr key={r.pmid} className="border-apollo-border border-b" data-testid={`${TEST}-pub-row`}>
              <td className={cn(TD, "min-w-[320px]")}>
                {hidden.has(r.pmid) ? (
                  <span className="font-medium">
                    <PubTitle value={r.title} />
                  </span>
                ) : (
                  <PaperTitle pmid={r.pmid} title={r.title} />
                )}
                {/* One line where it fits: the abbreviated journal, and the authors as headshots beside it. */}
                <div className="mt-0.5 flex items-start justify-between gap-3">
                <div className="text-muted-foreground min-w-0 leading-normal" title={r.journal ?? undefined}>
                  <PubMeta
                    pub={{ ...r, journal: r.journalAbbrev ?? r.journal }}
                    copy
                    extra={
                      r.stage === "none" ? (
                        <span className="text-xs">{NO_STAGE_LABEL}</span>
                      ) : (
                        <span data-testid="pub-row-stage">
                          <StageTag stage={r.stage} />
                        </span>
                      )
                    }
                  />
                </div>
                <AuthorPills authors={r.authors} footer={footer} max={3} match={match} compact />
                </div>
                {r.notable && (
                  <NotableLine
                    doc={r.notable}
                    more={reachTotal(r, types) - 1}
                    moreHref={docsHref(r.pmid, null)}
                  />
                )}
              </td>
              <td className={cn(TD, "text-right text-[15px] font-semibold")} data-testid={`${TEST}-cell-total`}>
                {reachTotal(r, types) > 0 ? (
                  <Link
                    href={docsHref(r.pmid, null)}
                    aria-label={`${reachTotal(r, types).toLocaleString()} citing documents of this paper`}
                    className={LINK}
                  >
                    {reachTotal(r, types).toLocaleString()}
                  </Link>
                ) : (
                  <Dash />
                )}
              </td>
              {types.map((t) => {
                const n = r[t];
                const label = `${noun(n, TYPE_NOUN[t])} citing this paper`;
                return (
                  <td key={t} className={cn(TD, "text-right")} data-testid={`${TEST}-cell-${t}`}>
                    {n <= 0 ? (
                      <Dash />
                    ) : modalListsExactly(t, n, hidden.has(r.pmid) ? undefined : modal.get(r.pmid), on) ? (
                      <ModalCount pmid={r.pmid} section={MODAL_SECTION[t]} label={label} className={LINK}>
                        {n.toLocaleString()}
                      </ModalCount>
                    ) : (
                      <Link href={docsHref(r.pmid, t)} aria-label={label} className={LINK}>
                        {n.toLocaleString()}
                      </Link>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DocumentTable({
  docs,
  papersHref,
}: {
  docs: ReachDocRow[];
  /** The Publications view filtered to one citing document; null when the URL
   *  can carry no more of them (the count is then not shown). */
  papersHref: (docId: number) => string | null;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[720px] border-collapse text-sm tabular-nums" data-testid={`${TEST}-documents`}>
        <thead>
          <tr className="bg-apollo-surface-2 text-left">
            <th className={TH}>Citing document</th>
            <th className={TH}>Type</th>
            <th className={TH}>Year</th>
            <th className={cn(TH, "text-right whitespace-normal")}>WCM papers cited</th>
          </tr>
        </thead>
        <tbody>
          {docs.map((d) => {
            const href = papersHref(d.docId);
            return (
              <tr key={`${d.level}:${d.docId}`} className="border-apollo-border border-b" data-testid={`${TEST}-doc-row`}>
                <td className={cn(TD, "min-w-[320px]")}>
                  <ExternalLink href={d.url} className="font-medium">
                    <PubTitle value={d.title} />
                  </ExternalLink>
                  {d.source && <div className="text-muted-foreground text-[13px]">{d.source}</div>}
                </td>
                <td className={TD}>{d.kind}</td>
                <td className={TD}>{d.year}</td>
                <td className={cn(TD, "text-right")}>
                  {href ? (
                    <Link
                      href={href}
                      aria-label={`${noun(d.papers, PAPERS)} cited by this document`}
                      className={LINK}
                    >
                      {d.papers.toLocaleString()}
                    </Link>
                  ) : (
                    <span className="text-muted-foreground text-xs">Remove a &ldquo;Cited by&rdquo; filter to open</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function PeopleTable({
  people,
  types,
  countHref,
  footer,
  bibliometrics,
}: {
  people: ReachPersonRow[];
  types: readonly ReachType[];
  /** The Publications view filtered to the person, and to one type when given. */
  countHref: (cwid: string, type: ReachType | null) => string;
  footer: PersonFooter;
  bibliometrics: (cwid: string) => string | null;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[820px] border-collapse text-sm tabular-nums" data-testid={`${TEST}-people`}>
        <thead>
          <tr className="bg-apollo-surface-2 text-left">
            <th className={TH}>Person</th>
            <th className={TH}>Org unit</th>
            <th className={TH}>Person type</th>
            <th className={cn(TH, "text-right whitespace-normal")}>Papers cited downstream</th>
            {types.map((t) => (
              <th key={t} className={cn(TH, "text-right whitespace-normal")}>
                Papers {REACH_TYPE_CITED[t]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {people.map((r) => (
            <tr key={r.cwid} className="border-apollo-border border-b" data-testid={`${TEST}-person-row`}>
              <PersonCell cwid={r.cwid} name={r.name} footer={footer} bibliometrics={bibliometrics(r.cwid)} />
              <td className={TD}>{r.orgUnit}</td>
              <td className={TD}>{r.personType}</td>
              <td className={cn(TD, "text-right")}>
                <Link
                  href={countHref(r.cwid, null)}
                  aria-label={`${noun(r.papers, PAPERS)} by ${r.name} cited downstream`}
                  className={LINK}
                >
                  {r.papers.toLocaleString()}
                </Link>
              </td>
              {types.map((t) => (
                <td key={t} className={cn(TD, "text-right")}>
                  {r[t] > 0 ? (
                    <Link
                      href={countHref(r.cwid, t)}
                      aria-label={`${noun(r[t], PAPERS)} by ${r.name} ${REACH_TYPE_CITED[t]}`}
                      className={LINK}
                    >
                      {r[t].toLocaleString()}
                    </Link>
                  ) : (
                    <Dash />
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** "clinical studies, registered trials or patents". */
function typePhrase(types: readonly ReachType[]): string {
  const names = types.map((t) => REACH_TYPE_LABEL[t].toLowerCase());
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}` : names[0];
}

export async function renderDownstreamReachReport({
  session,
  searchParams,
  basePath,
}: AdminReportProps): Promise<ReportRender> {
  // The page gate (`canViewDownstreamReachReport`) already refused; these are
  // the backstop, and with the flag off nothing below runs.
  if (!isDownstreamReachReportEnabled()) notFound();
  const params = await resolveReachParams(parseReachParams(toSearchParams(searchParams)), session);
  if (params.scope !== null && params.scope.length === 0) notFound();
  const { view } = params;
  const types = tickedTypes(params);
  const offset = (params.page - 1) * REACH_PAGE_SIZE;
  const [facets, areas, data, connections, baseline] = await Promise.all([
    loadDataQualityFacets(db.read),
    loadReachAreas(),
    loadReach(params, { views: [view], limit: REACH_PAGE_SIZE, offset }),
    // Only when its tab is open: no Connections query runs for another view.
    view === "connections" ? loadConnectionsPage(params, offset, REACH_PAGE_SIZE) : null,
    // A research area or unit set: the same figure without them (spec D3).
    loadReachBaseline(params),
  ]);
  const people = (data.people ?? []).slice(offset, offset + REACH_PAGE_SIZE);
  const pagePmids = data.pubs.map((r) => r.pmid);
  const [pubs, modal, hidden, docs, names] = await Promise.all([
    withReachPublicationDetails(params, data.pubs),
    // What the modal would list for this page's rows: decides each cell's link.
    loadModalCounts(params, pagePmids),
    // Papers the public modal will not open at all.
    loadModalHidden(pagePmids),
    withReachDocDetails(data.docs),
    loadPersonNames(params, data.people ?? []),
  ]);
  // One decision for everyone named on this page, not one per pill or row.
  const mayOpenBibliometrics = await loadBibliometricsAccess(
    view === "publications"
      ? [...new Set(pubs.flatMap((r) => r.authors.map((a) => a.cwid)))]
      : view === "people"
        ? people.map((r) => r.cwid)
        : view === "connections"
          ? connectionsPageCwids(connections)
          : [],
  );
  const labels = unitLabels(facets);
  const areaLabel = new Map(areas.map((a) => [a.id, a.label]));
  const chips = reachChips(params, labels, names, areaLabel);
  const href = (q: string) => `${basePath}?${q}`;
  /** The list behind each number (`reachLinks`). */
  const links = reachLinks(params);
  const baselineLinks = reachLinks(reachBaselineParams(params));
  const young = reachYoungParams(params);
  const bibliometrics = (cwid: string) => (mayOpenBibliometrics.has(cwid) ? bibliometricsHref(cwid) : null);
  const personFooter: PersonFooter = (cwid) =>
    personCardFooter(
      href(reachQueryString(params, { view: "publications", q: "", showAll: false, people: [...new Set([...params.people, cwid])] })),
      bibliometrics(cwid),
    );
  const resetHref = isReachDefault(params) ? null : view === "publications" ? basePath : href(`view=${view}`);
  const rail = (
    <Rail
      basePath={basePath}
      params={params}
      facets={facets}
      labels={labels}
      areas={areas}
      names={names}
      resetHref={resetHref}
    />
  );
  const tab = (v: ReachParams["view"], label: string, count: number | null) => (
    <ReportTab href={href(links.view(v))} current={view === v && !params.showAll} testId={`${TEST}-view-${v}`}>
      {count === null ? label : `${label} (${count.toLocaleString()})`}
    </ReportTab>
  );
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
  // The Sort by options for the ticked types only, in step with the headers.
  const sortOptions = Object.fromEntries(
    (Object.keys(REACH_SORT_LABEL) as ReachSort[])
      .filter((k) => !(REACH_TYPES as readonly string[]).includes(k) || types.includes(k as ReachType))
      .map((k) => [k, REACH_SORT_LABEL[k]]),
  ) as Record<ReachSort, string>;
  /** In scope, not cited by a ticked type: what the toggle adds after the cited ones. */
  const uncited = Math.max(0, data.scopeTotal - data.pubTotal);
  const allTypes = params.ctypes.length === 0 || params.ctypes.length === REACH_TYPES.length;

  return {
    // A fixed definition (spec E1): the chips are the one live summary of the filters.
    subtitle: (
      <p className="text-muted-foreground text-sm" data-testid={`${TEST}-subtitle`}>
        {REACH_DEFINITION}
      </p>
    ),
    aside: (
      <>
        <Button asChild variant="apollo" size="sm">
          <a
            href={`/api/edit/reports/downstream-reach?${reachQueryString(params, { q: "" })}`}
            data-testid={`${TEST}-download`}
          >
            <Download className="size-4" aria-hidden />
            Export spreadsheet
          </a>
        </Button>
        <span className="text-muted-foreground text-xs" data-testid={`${TEST}-download-note`}>
          {connections?.status === "lists" || connections?.status === "pairs"
            ? "Publications, Citing documents, People, Connections and Criteria sheets"
            : "Publications, Citing documents, People and Criteria sheets"}
          {data.pubTotal > REACH_LIST_CAP && " · Publications lists the first rows only; the Criteria sheet says how many"}
          {docsTooWide(data.pubTotal) &&
            " · Citing documents is not listed for a selection this wide; the Criteria sheet says so"}
        </span>
      </>
    ),
    main: (
      <ReportLayout rail={rail}>
        <div className="flex min-w-0 flex-col gap-4 text-sm">
          <div className="lg:hidden">
            <FiltersSheet
              activeCount={chips.filter((c) => c.removeQuery !== null).length}
              testId={`${TEST}-filters-sheet-trigger`}
            >
              {rail}
            </FiltersSheet>
          </div>
          <FilterChips
            chips={chips.map((c) => ({
              group: c.group,
              value: c.value,
              mono: c.mono,
              removeHref: c.removeQuery === null ? null : href(c.removeQuery),
            }))}
            testId={`${TEST}-chips`}
          />
          {/* The headline (spec D1, D2): every figure links to the list of exactly what it counts. */}
          <section className="flex flex-col gap-4" aria-label="Headline figures" data-testid={`${TEST}-tiles`}>
            <div className="flex flex-wrap items-baseline gap-x-6 gap-y-2">
              <p className="m-0 text-base">
                <Link
                  href={href(links.cited())}
                  aria-label={`${noun(data.pubTotal, PUBLICATIONS)} ${allTypes ? "cited downstream" : `cited by ${typePhrase(types)}`}`}
                  className={cn(LINK, BIG)}
                  data-testid={`${TEST}-tile-cited`}
                >
                  {data.pubTotal.toLocaleString()}
                </Link>
                <span className="text-muted-foreground px-2 text-xl">of</span>
                <Link
                  href={href(links.scope())}
                  aria-label={`${noun(data.scopeTotal, PUBLICATIONS)} in scope, cited or not`}
                  className={cn(LINK, BIG)}
                  data-testid={`${TEST}-tile-scope`}
                >
                  {data.scopeTotal.toLocaleString()}
                </Link>{" "}
                publications in scope were {allTypes ? "cited downstream" : `cited by ${typePhrase(types)}`}{" "}
                <strong className="tabular-nums" data-testid={`${TEST}-tile-share`}>
                  ({reachShare(data.pubTotal, data.scopeTotal)})
                </strong>
              </p>
              {baseline && (
                <p className="text-muted-foreground m-0 text-sm" data-testid={`${TEST}-baseline`}>
                  {reachBaselineLabel(params)}: <strong className="text-foreground">{reachShare(baseline.cited, baseline.scope)}</strong> (
                  <Link
                    href={href(baselineLinks.cited())}
                    aria-label={`${noun(baseline.cited, PUBLICATIONS)} cited downstream, any research area or unit`}
                    className={LINK}
                  >
                    {baseline.cited.toLocaleString()}
                  </Link>{" "}
                  of{" "}
                  <Link
                    href={href(baselineLinks.scope())}
                    aria-label={`${noun(baseline.scope, PUBLICATIONS)} in scope, any research area or unit`}
                    className={LINK}
                  >
                    {baseline.scope.toLocaleString()}
                  </Link>
                  )
                </p>
              )}
            </div>
            <dl className="m-0 grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3 lg:grid-cols-5">
              {REACH_TYPES.map((t) => (
                <div key={t} className="flex min-w-0 flex-col-reverse">
                  <dt className="text-muted-foreground text-sm">papers {REACH_TYPE_CITED[t]}</dt>
                  <dd className="m-0">
                    <Link
                      href={href(links.type(t))}
                      aria-label={`${noun(data.typePapers[t], PUBLICATIONS)} ${REACH_TYPE_CITED[t]}`}
                      className={cn(LINK, "text-[28px] leading-none font-bold tabular-nums")}
                      data-testid={`${TEST}-tile-${t}`}
                    >
                      {data.typePapers[t].toLocaleString()}
                    </Link>
                  </dd>
                </div>
              ))}
            </dl>
            <p className="text-muted-foreground m-0 text-xs">A paper can count under more than one type.</p>
            {young && data.young !== null && data.young > 0 && (
              <p className="m-0 text-[13px]" data-testid={`${TEST}-young`}>
                <Link
                  href={href(reachLinks(young).scope())}
                  aria-label={`${noun(data.young, PUBLICATIONS)} too young for the window, not counted`}
                  className={LINK}
                >
                  {data.young.toLocaleString()}
                </Link>{" "}
                {data.young === 1 ? "paper" : "papers"} published after{" "}
                <span data-not-a-count>{reachWindowCutoff(params)}</span> {data.young === 1 ? "is" : "are"} not counted: too
                young for the <span data-not-a-count>{params.window}</span>-year window.
              </p>
            )}
            {data.byYear && data.byYear.length > 1 && (
              <div className="flex flex-wrap gap-x-5 gap-y-2 text-xs" aria-label="Share cited downstream by publication year" data-testid={`${TEST}-strip`}>
                {data.byYear.map((y) => {
                  const yearLinks = reachLinks({ ...params, from: y.year, to: y.year });
                  return (
                    <div key={y.year} className="flex flex-col gap-1">
                      <span className="font-medium" data-not-a-count>
                        {y.year}
                      </span>
                      <span className="bg-apollo-surface-2 block h-1.5 w-14 overflow-hidden rounded-full" aria-hidden>
                        <span className="bg-apollo-slate block h-full" style={{ width: reachShare(y.cited, y.scope) }} />
                      </span>
                      <span className="text-muted-foreground tabular-nums">
                        {reachShare(y.cited, y.scope)} (
                        <Link href={href(yearLinks.cited())} aria-label={`${noun(y.cited, PUBLICATIONS)} from ${y.year} cited downstream`} className={LINK}>
                          {y.cited.toLocaleString()}
                        </Link>{" "}
                        of{" "}
                        <Link href={href(yearLinks.scope())} aria-label={`${noun(y.scope, PUBLICATIONS)} from ${y.year} in scope`} className={LINK}>
                          {y.scope.toLocaleString()}
                        </Link>
                        )
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
          <ReportCard className="overflow-hidden p-0 sm:p-0">
            <nav className="border-apollo-border flex flex-wrap gap-x-5 gap-y-1 border-b px-4" aria-label="Report views">
              {tab("publications", "Publications", data.pubTotal)}
              {tab("documents", "Citing documents", data.docTotal)}
              {tab("people", "People", data.peopleTotal)}
              {tab("connections", "Connections", null)}
            </nav>
            {view === "publications" ? (
              <PublicationModalProvider>
                {params.showAll ? (
                  <p className="text-muted-foreground px-4 py-3 text-[13px]" data-testid={`${TEST}-show-all`}>
                    Every publication in scope: those cited downstream first, in the order chosen, then those not
                    cited, newest first.{" "}
                    <Link href={href(links.cited())} className={LINK} data-testid={`${TEST}-uncited-toggle`}>
                      Hide papers not cited downstream
                    </Link>
                  </p>
                ) : (
                  // A new Sort by pick starts highest first, so the toolbar drops `order`.
                  toolbar(
                    { q: "", sort: "cited", asc: false },
                    <>
                      <SearchField label="Search title, PMID or author" placeholder="e.g. 12345678" value={params.q} />
                      <SortSelect<ReachSort> name="sort" value={params.sort} options={sortOptions} />
                      {uncited > 0 && (
                        <Link
                          href={href(links.scope())}
                          className={cn(LINK, "text-[13px]")}
                          aria-label={`Show the ${noun(uncited, PAPERS)} not cited downstream, after those cited`}
                          data-testid={`${TEST}-uncited-toggle`}
                        >
                          Show papers not cited downstream ({uncited.toLocaleString()})
                        </Link>
                      )}
                    </>,
                  )
                )}
                <PublicationTable
                  pubs={pubs}
                  types={types}
                  modal={modal}
                  hidden={hidden}
                  on={modalGroupsOn()}
                  docsHref={(pmid, type) => href(links.paperDocs(pmid, type))}
                  footer={personFooter}
                  sorted={params.showAll ? null : { sort: params.sort, asc: params.asc }}
                  sortHref={(sort, asc) => href(reachQueryString(params, { sort, asc }))}
                  match={params.types.length > 0 ? (a) => params.types.includes(a.roleCategory ?? "") : undefined}
                />
                {data.pubMatched === 0 && (
                  <p className="text-muted-foreground px-4 pt-3 text-[13px]">
                    {params.q
                      ? "No publications match the search."
                      : "No publications match. Try another stage or citing type, or widen the years."}
                  </p>
                )}
                {pager(data.pubMatched)}
              </PublicationModalProvider>
            ) : view === "documents" && data.docsWithheld != null ? (
              <p className="text-muted-foreground px-4 py-3 text-[13px]" data-testid={`${TEST}-docs-too-wide`}>
                This selection is too wide to list citing documents. It covers{" "}
                <Link
                  href={href(links.cited())}
                  aria-label={`${noun(data.docsWithheld, PUBLICATIONS)} cited downstream in this selection`}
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
                  { docSort: "papers" },
                  <>
                    <span className="text-muted-foreground flex-[1_1_220px] text-[13px]">
                      One row per clinical study, registered trial, guideline or policy document, systematic
                      review, or invention
                      (related patents are one row).
                    </span>
                    <SortSelect<ReachDocSort> name="dsort" value={params.docSort} options={REACH_DOC_SORT_LABEL} />
                  </>,
                )}
                <DocumentTable
                  docs={docs}
                  papersHref={(docId) => {
                    const q = links.docPapers(docId);
                    return q === null ? null : href(q);
                  }}
                />
                {data.docTotal === 0 && (
                  <p className="text-muted-foreground px-4 pt-3 text-[13px]">
                    No citing documents match. Try another stage or citing type, or widen the years.
                  </p>
                )}
                {pager(data.docTotal ?? 0)}
              </>
            ) : view === "connections" && connections ? (
              <ConnectionsPanel
                page={connections}
                params={params}
                pageSize={REACH_PAGE_SIZE}
                href={href}
                footer={personFooter}
                bibliometrics={bibliometrics}
                peopleHref={href(links.view("people"))}
              />
            ) : (
              <>
                {toolbar(
                  { q: "" },
                  <SearchField label="Search name or CWID" placeholder="e.g. a name" value={params.q} />,
                )}
                <PeopleTable
                  people={people}
                  types={types}
                  countHref={(cwid, type) => href(links.person(cwid, type))}
                  footer={personFooter}
                  bibliometrics={bibliometrics}
                />
                {(data.people ?? []).length === 0 && (
                  <p className="text-muted-foreground px-4 pt-3 text-[13px]">
                    {params.q
                      ? "No people match the search."
                      : `No scholar has ${MIN_REACH_PAPERS} or more first- or senior-author papers cited downstream for this combination.`}
                  </p>
                )}
                {pager((data.people ?? []).length)}
              </>
            )}
          </ReportCard>
          {/* The method, one entry per term (spec Smaller fixes); the type entries are the headers' tooltips. */}
          <details className="text-muted-foreground max-w-[760px] text-[13px]" data-testid={`${TEST}-how-counted`}>
            <summary className="text-apollo-slate w-fit cursor-pointer hover:underline">How these numbers are counted</summary>
            <dl className="mt-2 grid gap-x-4 gap-y-2 sm:grid-cols-[180px_1fr]">
              {[
                ["Cited downstream", `${REACH_COUNTING_RULE} Every number opens the list of what it counts.`],
                ...REACH_TYPES.map((t) => [REACH_TYPE_LABEL[t], REACH_TYPE_DEFINITION[t]]),
                ["Types", REACH_REVIEW_RULE],
                ["Authors' own work", REACH_OWN_WORK_RULE],
                ["People tab", REACH_PEOPLE_RULE],
                ["Stages", REACH_STAGE_RULE],
                ["Sources", REACH_SOURCES.replace(/^Sources: /, "")],
              ].map(([term, text]) => (
                <div key={term} className="contents">
                  <dt className="text-foreground font-medium">{term}</dt>
                  <dd className="m-0">{text}</dd>
                </div>
              ))}
            </dl>
          </details>
        </div>
      </ReportLayout>
    ),
  };
}
