/**
 * Report 25 — "Patent citations" body (mockup: `PatentReport.dc.html`,
 * 2026-11-26). Built from report 24's parts (`citation-report-parts.tsx`,
 * `report-ui.tsx`): the filter rail, the chips, the results card with its
 * three tabs, each with its own search or sort form and pages of
 * `PATENT_PAGE_SIZE`. The rail's Assignee checklist carries the invention
 * counts. The export button rides the report header (`aside`), the links to
 * reports 24 and 27 the back-link row (`related`).
 *
 * Filters, search, sort, tab and page are the URL. The only client state is
 * which rows are open (`Disclosure`); what an open row shows is rendered
 * here, for the rows on the page only. A count of papers or inventions opens
 * its whole list in the count panel (`bibliometrics-count-panel.tsx`), paged
 * from the download route's `list`.
 *
 * Parser, access scope, loaders, chips and the workbook live in
 * `lib/edit/patent-citations-report.ts`; the download route
 * (`/api/edit/reports/patent-citations`) takes the same query string.
 */
import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { Download } from "lucide-react";

import { CountPanelProvider, PanelCount } from "@/components/edit/bibliometrics-count-panel";
import { FiltersSheet } from "@/components/edit/filters-sheet";
import {
  AuthorPills,
  CitationRail,
  ExternalLink,
  LIST_HEAD,
  Pager,
  PeopleOutsideTypesNote,
  PersonCell,
  personCardFooter,
  personFacetOptions,
  plural,
  PubMeta,
  RADIO,
  RADIO_INPUT,
  RelatedReport,
  SearchField,
  SortSelect,
  summarize,
  TD,
  TH,
  Toolbar,
  toSearchParams,
  YearRange,
  type PersonFooter,
} from "@/components/edit/reports/citation-report-parts";
import { loadReachRelated } from "@/components/edit/reports/policy-citations-body";
import { Disclosure } from "@/components/edit/reports/policy-citations-client";
import { RailChecklist } from "@/components/edit/reports/rail-checklist";
import { FilterChips, RailSection, ReportCard, ReportLayout } from "@/components/edit/reports/report-ui";
import { PubTitle } from "@/components/publication/pub-html";
import { Button } from "@/components/ui/button";
import { loadDataQualityFacets } from "@/lib/api/data-quality";
import { db } from "@/lib/db";
import { bibliometricsHref, loadBibliometricsAccess } from "@/lib/edit/bibliometrics-access";
import {
  INVENTION_SORT_LABEL,
  INVENTIONS_SHOWN,
  isPatentCitationDefault,
  isPatentCitationsReportEnabled,
  loadPatentCitations,
  loadPersonInventions,
  parsePatentCitationParams,
  PATENT_INVENTIONS_CAP,
  PATENT_LAG_NOTICE,
  PATENT_LIST_CAP,
  PATENT_PAGE_SIZE,
  PATENT_SORT_LABEL,
  PATENT_SOURCES,
  patentCitationChips,
  patentCitationQueryString,
  patentHolder,
  patentYearLabel,
  relatedPatentsLabel,
  WHERE_CITED_LABEL,
  WHERE_LABEL,
  withInventionDetails,
  withPublicationDetails,
  type CitingInvention,
  type InventionRow,
  type InventionSort,
  type PatentCitationParams,
  type PatentPersonRow,
  type PatentPubRow,
  type PatentSort,
  type WhereCited,
} from "@/lib/edit/patent-citations-report";
import {
  citationActiveFilters,
  fiscalLabel,
  loadPersonNames,
  parsePolicyCitationParams,
  policyCitationQueryString,
  UNKNOWN_PERSON,
  yearSpan,
} from "@/lib/edit/policy-citations-report";
import { loadPeopleOutsideTypes } from "@/lib/edit/downstream-reach-report";
import { unitLabels } from "@/lib/edit/person-filter";
import { reportMetaFor } from "@/lib/edit/report-meta";
import type { AdminReportProps, ReportRender } from "@/lib/edit/report-registry";
import { StatTabs, type StatTab } from "@/components/edit/reports/stat-tabs";
import { cn, htmlToPlainText } from "@/lib/utils";

/** The download route, which also serves the count panel's lists (`list`). */
const API = "/api/edit/reports/patent-citations";
/** A count panel list's URL: the list's name and argument. */
type ListUrl = (list: Record<string, string>, over?: Partial<PatentCitationParams>) => string;
const PAPERS: [string, string] = ["paper", "papers"];
const INVENTIONS: [string, string] = ["citing invention", "citing inventions"];

/** The Person facet offers this many people (by papers cited in a patent). */
const FACET_PEOPLE = 50;
const PUB_COLS = "grid grid-cols-[minmax(0,1fr)_100px_110px] gap-x-5 px-4";
const INVENTION_COLS = "grid grid-cols-[minmax(0,1fr)_200px_90px_100px] gap-x-4 px-4";
const EXPANDER = "col-span-full mt-2.5 min-h-9 justify-self-start";
const MUTED = "text-muted-foreground text-[13px]";

const dot = (parts: (string | false | null)[]) => parts.filter(Boolean).join(" · ");

/** One citing invention under a publication: the patent that stands for it. */
function InventionEntry({ d }: { d: CitingInvention }) {
  return (
    <div data-testid="patent-citations-invention">
      <ExternalLink href={d.url} className="font-medium">
        {d.title}
      </ExternalLink>
      <div className={MUTED}>
        {dot([
          patentHolder(d),
          patentYearLabel(d.year, d.application),
          d.number,
          relatedPatentsLabel(d.docs),
          WHERE_CITED_LABEL[d.where],
        ])}
      </div>
    </div>
  );
}

function PublicationList({ pubs, footer, listUrl }: { pubs: PatentPubRow[]; footer: PersonFooter; listUrl: ListUrl }) {
  /** Every invention citing one paper: the column's number and the note under its newest few. */
  const inventions = (r: PatentPubRow) => (
    <PanelCount
      n={r.inventions}
      className=""
      label={`All ${r.inventions.toLocaleString()} inventions citing this paper`}
      testId="patent-citations-pub-inventions"
      spec={{
        key: `pub-inventions-${r.pmid}`,
        title: "Inventions citing this paper",
        note: htmlToPlainText(r.title),
        kind: "items",
        n: r.inventions,
        noun: INVENTIONS,
        url: listUrl({ list: "pub-inventions", pmid: r.pmid }),
      }}
    />
  );
  return (
    <div className="overflow-x-auto">
      <div className="min-w-[620px]" data-testid="patent-citations-publications">
        <div className={cn(LIST_HEAD, PUB_COLS)}>
          <span>Publication</span>
          <span className="text-right">Inventions</span>
          <span className="text-right">Latest patent</span>
        </div>
        {pubs.map((r) => (
          <div
            key={r.pmid}
            className={cn(PUB_COLS, "border-apollo-border items-start border-b py-3")}
            data-testid="patent-citations-pub-row"
          >
            <div className="min-w-0">
              <div className="font-medium">
                <PubTitle value={r.title} />
              </div>
              <div className="text-muted-foreground mt-0.5 leading-normal">
                <PubMeta pub={r} copy />
              </div>
              <AuthorPills authors={r.authors} footer={footer} />
            </div>
            <span className="text-right tabular-nums">{inventions(r)}</span>
            <span className="text-right tabular-nums">{r.latest ?? "–"}</span>
            <Disclosure
              show={plural(r.inventions, "citing invention", "citing inventions")}
              hide="Hide citing inventions"
              className={EXPANDER}
            >
              <div
                className="bg-apollo-surface-2 border-apollo-border col-span-full mt-1 flex flex-col gap-2.5 rounded-lg border px-4 py-3 leading-normal"
                data-testid="patent-citations-inventions"
              >
                {r.shown.map((d) => (
                  <InventionEntry key={d.key} d={d} />
                ))}
                {r.inventions > r.shown.length && (
                  <p className={MUTED}>
                    The newest {r.shown.length.toLocaleString()} of {inventions(r)} citing inventions.
                  </p>
                )}
              </div>
            </Disclosure>
          </div>
        ))}
      </div>
    </div>
  );
}

function InventionList({ inventions, listUrl }: { inventions: InventionRow[]; listUrl: ListUrl }) {
  /** The WCM papers one invention cites: the column's number and the note under its newest few. */
  const papers = (d: InventionRow) => (
    <PanelCount
      n={d.papers}
      className=""
      label={`All ${d.papers.toLocaleString()} WCM papers this invention cites`}
      testId="patent-citations-invention-papers"
      spec={{
        key: `invention-papers-${d.key}`,
        title: "WCM papers cited",
        note: d.title,
        kind: "items",
        n: d.papers,
        noun: PAPERS,
        url: listUrl({ list: "invention-papers", inv: d.key }),
      }}
    />
  );
  return (
    <div className="overflow-x-auto">
      <div className="min-w-[720px]" data-testid="patent-citations-invention-list">
        <div className={cn(LIST_HEAD, INVENTION_COLS)}>
          <span>Invention</span>
          <span>Assignee</span>
          <span>Year</span>
          <span className="text-right">WCM papers</span>
        </div>
        {inventions.map((d) => (
          <div
            key={d.key}
            className={cn(INVENTION_COLS, "border-apollo-border items-start border-b py-3")}
            data-testid="patent-citations-invention-row"
          >
            <div className="min-w-0">
              <ExternalLink href={d.url} className="font-medium">
                {d.title}
              </ExternalLink>
              <div className={MUTED}>{dot([d.number, relatedPatentsLabel(d.docs)])}</div>
            </div>
            <span className="min-w-0">{patentHolder(d)}</span>
            <span className="tabular-nums">
              {d.year ?? "–"}
              {d.application && <span className="text-muted-foreground block text-xs">application</span>}
            </span>
            <span className="text-right tabular-nums">{papers(d)}</span>
            <Disclosure
              show={`Show WCM papers cited (${d.papers.toLocaleString()})`}
              hide="Hide WCM papers cited"
              className={EXPANDER}
            >
              <ul className="col-span-full m-0 mt-1 flex list-none flex-col gap-2 p-0 text-[13px]">
                {d.shown.map((p) => (
                  <li key={p.pmid}>
                    <PubTitle value={p.title} />
                    <div className="text-muted-foreground">
                      <PubMeta pub={p} />
                    </div>
                  </li>
                ))}
                {d.papers > d.shown.length && (
                  <li className="text-muted-foreground">
                    The newest {d.shown.length} of {papers(d)}.
                  </li>
                )}
              </ul>
            </Disclosure>
          </div>
        ))}
      </div>
    </div>
  );
}

function PeopleTable({
  people,
  inventions,
  papersHref,
  inventionsHref,
  listUrl,
  footer,
  bibliometrics,
}: {
  people: PatentPersonRow[];
  inventions: ReadonlyMap<string, number>;
  /** The Publications and Inventions tabs filtered to a person: each panel's own link. */
  papersHref: (cwid: string) => string;
  inventionsHref: (cwid: string) => string;
  listUrl: ListUrl;
  footer: PersonFooter;
  /** A person's Bibliometrics link, null when the viewer may not open it. */
  bibliometrics: (cwid: string) => string | null;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[760px] border-collapse text-sm tabular-nums" data-testid="patent-citations-people">
        <thead>
          <tr className="bg-apollo-surface-2 text-left">
            <th className={TH}>Person</th>
            <th className={TH}>Org unit</th>
            <th className={TH}>Person type</th>
            <th className={TH}>Primary institution</th>
            <th className={cn(TH, "text-right whitespace-normal")}>Papers cited</th>
            <th className={cn(TH, "text-right whitespace-normal")}>Citing inventions</th>
          </tr>
        </thead>
        <tbody>
          {people.map((r) => (
            <tr key={r.cwid} className="border-apollo-border border-b" data-testid="patent-citations-person-row">
              <PersonCell cwid={r.cwid} name={r.name} footer={footer} bibliometrics={bibliometrics(r.cwid)} />
              <td className={TD}>{r.orgUnit}</td>
              <td className={TD}>{r.personType}</td>
              <td className={TD}>{r.institution}</td>
              <td className={cn(TD, "text-right")}>
                <PanelCount
                  n={r.papers}
                  className=""
                  label={`${r.name}: ${plural(r.papers, "paper", "papers")} cited in a patent`}
                  testId="patent-citations-person-papers"
                  spec={{
                    key: `person-papers-${r.cwid}`,
                    title: `${r.name}: papers cited in a patent`,
                    note: "",
                    who: { cwid: r.cwid, name: r.name },
                    kind: "items",
                    n: r.papers,
                    noun: PAPERS,
                    url: listUrl({ list: "papers" }, { people: [r.cwid], sort: "inventions" }),
                    link: { href: papersHref(r.cwid), label: "Open in the Publications tab" },
                  }}
                />
              </td>
              <td className={cn(TD, "text-right")}>
                <PanelCount
                  n={inventions.get(r.cwid) ?? 0}
                  className=""
                  label={`${r.name}: ${plural(inventions.get(r.cwid) ?? 0, "citing invention", "citing inventions")}`}
                  testId="patent-citations-person-inventions"
                  spec={{
                    key: `person-inventions-${r.cwid}`,
                    title: `${r.name}: citing inventions`,
                    note: "",
                    who: { cwid: r.cwid, name: r.name },
                    kind: "items",
                    n: inventions.get(r.cwid) ?? 0,
                    noun: INVENTIONS,
                    url: listUrl({ list: "inventions" }, { people: [r.cwid], inventionSort: "recent" }),
                    link: { href: inventionsHref(r.cwid), label: "Open in the Inventions tab" },
                  }}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export async function renderPatentCitationsReport({
  session,
  searchParams,
  basePath,
}: AdminReportProps): Promise<ReportRender> {
  // The page gate (`canViewPatentCitationsReport`) is the access check; this
  // only repeats its flag half.
  if (!isPatentCitationsReportEnabled()) notFound();
  const params = parsePatentCitationParams(toSearchParams(searchParams));
  const { view } = params;
  const offset = (params.page - 1) * PATENT_PAGE_SIZE;
  const [facets, data, policy, reach] = await Promise.all([
    loadDataQualityFacets(db.read),
    loadPatentCitations(params),
    // Report 24, for the link beside "All reports".
    reportMetaFor("24"),
    loadReachRelated(session, params),
  ]);
  const onPage = <T,>(rows: readonly T[]) => rows.slice(offset, offset + PATENT_PAGE_SIZE);
  // Details for this page's rows only; each loader tests the filters again.
  const people = view === "people" ? onPage(data.people) : [];
  const [pubs, inventions, personInventions] = await Promise.all([
    view === "publications" ? withPublicationDetails(params, onPage(data.pubs), { inventions: true }) : [],
    view === "inventions" ? withInventionDetails(params, onPage(data.inventions), { papers: true }) : [],
    loadPersonInventions(
      params,
      people.map((r) => r.cwid),
    ),
  ]);
  const [names, outsideTypes, mayOpenBibliometrics] = await Promise.all([
    loadPersonNames(params, data.facetPeople),
    // The picked people the Person type filter leaves out, for the note under the chips.
    loadPeopleOutsideTypes(params),
    // One decision for everyone named on this page, not one per pill or row.
    loadBibliometricsAccess(
      view === "people" ? people.map((r) => r.cwid) : [...new Set(pubs.flatMap((r) => r.authors.map((a) => a.cwid)))],
    ),
  ]);
  const labels = unitLabels(facets);
  const chips = patentCitationChips(params, labels, names);
  const href = (q: string) => `${basePath}?${q}`;
  const qs = (over: Partial<PatentCitationParams> = {}) => href(patentCitationQueryString(params, over));
  // A list is the filters, not the tab, its search or its page; the panel adds `&page=N`.
  const listUrl: ListUrl = (list, over = {}) =>
    `${API}?${patentCitationQueryString(params, { view: "publications", q: "", ...over })}&${new URLSearchParams(list)}`;
  const bibliometrics = (cwid: string) => (mayOpenBibliometrics.has(cwid) ? bibliometricsHref(cwid) : null);
  // The card's button adds the person to whoever is already ticked (papers by
  // any of them) and lands on By publication; a search typed on another tab is dropped.
  const personFooter: PersonFooter = (cwid) =>
    personCardFooter(
      qs({
        view: "publications",
        q: view === "publications" ? params.q : "",
        people: [...new Set([...params.people, cwid])],
      }),
      bibliometrics(cwid),
    );
  // Never the bare URL: that is a first visit, which lands a unit
  // administrator on their own units (`patentCitationLanding`). An explicit `view` is the
  // report's defaults over every unit, so Reset does not bounce back.
  const resetHref = isPatentCitationDefault(params) ? null : href(`view=${view}`);
  const patentYear = yearSpan(params.cfrom, params.cto);
  const assigneeOptions = [
    ...data.assigneeOptions.map((a) => ({ value: a.name, label: a.name, count: a.inventions })),
    ...params.assignees
      .filter((a) => !data.assigneeOptions.some((o) => o.name === a))
      .map((a) => ({ value: a, label: a, count: 0 })),
  ];
  const rail = (
    <CitationRail
      basePath={basePath}
      testId="patent-citations"
      params={params}
      facets={facets}
      labels={labels}
      resetHref={resetHref}
      hidden={
        <>
          <input type="hidden" name="view" value={view} />
          <input type="hidden" name="sort" value={params.sort} />
          <input type="hidden" name="isort" value={params.inventionSort} />
          {params.q && <input type="hidden" name="q" value={params.q} />}
        </>
      }
      citing={{
        title: "Citing patents",
        help: "Which patents are counted, in every number.",
        children: (
          <>
            <RailSection
              label="Year granted or published"
              summary={patentYear ?? "Any"}
              testId="patent-citations-patent-year"
            >
              <YearRange
                from={{ name: "cfrom", value: params.cfrom }}
                to={{ name: "cto", value: params.cto }}
                what="patent year"
              />
            </RailSection>
            <RailSection
              label="Assignee"
              summary={summarize(params.assignees)}
              defaultOpen
              testId="patent-citations-assignee"
            >
              <RailChecklist
                name="assignee"
                roomy
                options={assigneeOptions}
                selected={params.assignees}
                searchPlaceholder="Search assignees…"
                collapseAfter={10}
                countLabel="Inventions"
              />
              <span className="text-muted-foreground text-xs">
                The {data.assigneeOptions.length.toLocaleString()} assignees with the most citing inventions.
                Names are as USPTO records them, so one company can appear under several spellings.
              </span>
            </RailSection>
            <RailSection label="Where cited" summary={WHERE_LABEL[params.where]} testId="patent-citations-where">
              <div className="flex flex-col gap-2">
                {(Object.keys(WHERE_LABEL) as WhereCited[]).map((w) => (
                  <label key={w} className={RADIO}>
                    <input
                      type="radio"
                      name="where"
                      value={w}
                      defaultChecked={params.where === w}
                      className={RADIO_INPUT}
                    />
                    {WHERE_LABEL[w]}
                  </label>
                ))}
              </div>
            </RailSection>
          </>
        ),
      }}
      personOptions={personFacetOptions(
        data.facetPeople,
        params.people,
        data.facetPeople.slice(0, FACET_PEOPLE),
        (r) => r.papers,
        names,
      )}
      personNote={`The ${FACET_PEOPLE} people with the most papers cited in a patent. Anyone else: open them from the By person tab.`}
    />
  );
  const tab = (v: PatentCitationParams["view"], label: string, count: number): StatTab => ({
    key: v,
    label,
    count,
    href: qs({ view: v, q: "" }),
    current: view === v,
    testId: `patent-citations-view-${v}`,
  });
  /** The tab's GET form: everything in the URL except what the form itself sets. */
  const toolbar = (own: Partial<PatentCitationParams>, children: ReactNode) => (
    <Toolbar basePath={basePath} query={patentCitationQueryString(params, own)} testId="patent-citations-toolbar">
      {children}
    </Toolbar>
  );
  const pager = (total: number) => (
    <Pager
      page={params.page}
      total={total}
      pageSize={PATENT_PAGE_SIZE}
      href={(page) => qs({ page })}
      testId="patent-citations-pager"
    />
  );
  const none = (what: string) => (
    <p className={cn(MUTED, "px-4 pt-3")}>
      {params.q ? `No ${what} match the search.` : `No ${what} match. Try widening the filters.`}
    </p>
  );
  const published = yearSpan(params.from, params.to, fiscalLabel(params));
  const cut = (sheet: string, total: number, cap: number) =>
    total > cap && `${sheet} lists the first ${cap.toLocaleString()} of ${total.toLocaleString()}`;
  const overCap = [
    cut("Publications", data.pubTotal, PATENT_LIST_CAP),
    cut("Inventions", data.inventionTotal, PATENT_INVENTIONS_CAP),
  ];

  return {
    // The who-filters both reports share ride along; report 24 keeps its own defaults for the rest.
    related: (
      <>
        <RelatedReport
          name={policy.name}
          href={`/edit/reports/${policy.slug}?${policyCitationQueryString(
            parsePolicyCitationParams(new URLSearchParams()),
            { types: params.types, units: params.units, people: params.people, positions: params.positions },
          )}`}
          testId="patent-citations-related"
        />
        {reach && <RelatedReport {...reach} also testId="patent-citations-related-reach" />}
      </>
    ),
    subtitle: (
      <p className="text-muted-foreground text-sm" data-testid="patent-citations-subtitle">
        Cited in a US patent ·{" "}
        {dot([
          published ? `published ${published}` : "any publication year",
          params.units.length === 0 ? "all units" : params.units.map((u) => labels.get(u) ?? u).join("; "),
          patentYear && `patents granted or published ${patentYear}`,
          params.assignees.length > 0 && `assignee ${summarize(params.assignees)}`,
          params.where !== "any" && WHERE_CITED_LABEL[params.where],
        ])}
      </p>
    ),
    aside: (
      <>
        <Button asChild variant="apollo" size="sm">
          <a
            href={`/api/edit/reports/patent-citations?${patentCitationQueryString(params, { q: "" })}`}
            data-testid="patent-citations-download"
          >
            <Download className="size-4" aria-hidden />
            Download spreadsheet
          </a>
        </Button>
        <span className="text-muted-foreground text-xs" data-testid="patent-citations-download-note">
          {dot(["Publications, Inventions, People and Criteria sheets", ...overCap])}
        </span>
      </>
    ),
    main: (
      // Any change to the URL closes an open list: it counted the old filters.
      <CountPanelProvider query={patentCitationQueryString(params, { page: params.page })} articles={{}}>
        <p
          role="note"
          className="mt-5 rounded-lg border border-[var(--apollo-amber-tint-border)] bg-[var(--apollo-amber-tint)] px-4 py-3 text-[13px] leading-normal text-[var(--apollo-ink-2)]"
          data-testid="patent-citations-lag-notice"
        >
          {PATENT_LAG_NOTICE}
        </p>
        <ReportLayout rail={rail}>
          <div className="flex min-w-0 flex-col gap-4 text-sm">
            <div className="lg:hidden">
              <FiltersSheet
                activeCount={citationActiveFilters(chips, params)}
                testId="patent-citations-filters-sheet-trigger"
              >
                {rail}
              </FiltersSheet>
            </div>
            <FilterChips
              chips={chips.map((c) => ({
                group: c.group,
                value: c.value,
                mono: c.mono,
                removeHref: href(c.removeQuery),
              }))}
              testId="patent-citations-chips"
            />
            <PeopleOutsideTypesNote
              names={outsideTypes.map((c) => names.get(c) ?? UNKNOWN_PERSON)}
              everyTypeHref={qs({ types: [] })}
              testId="patent-citations-person-outside"
            />
            <StatTabs
              panelId="patent-citations-panel"
              tabs={[
                tab("publications", "Publications", data.pubTotal),
                tab("inventions", "Inventions", data.inventionTotal),
                tab("people", "People", data.peopleTotal),
              ]}
            />
            <ReportCard id="patent-citations-panel" role="tabpanel" aria-labelledby={`patent-citations-panel-tab-${view}`} className="overflow-hidden p-0 sm:p-0">
              {view === "publications" ? (
                <>
                  {toolbar(
                    { q: "", sort: "inventions" },
                    <>
                      <SearchField label="Search title, PMID or author" placeholder="e.g. 12345678" value={params.q} />
                      <SortSelect<PatentSort> name="sort" value={params.sort} options={PATENT_SORT_LABEL} />
                    </>,
                  )}
                  <PublicationList pubs={pubs} footer={personFooter} listUrl={listUrl} />
                  {data.pubs.length === 0 && none("publications")}
                  {pager(data.pubs.length)}
                </>
              ) : view === "inventions" ? (
                <>
                  {toolbar(
                    { q: "", inventionSort: "papers" },
                    <>
                      <SearchField
                        label="Search patent title, number or assignee"
                        placeholder="e.g. a company"
                        value={params.q}
                      />
                      <SortSelect<InventionSort>
                        name="isort"
                        value={params.inventionSort}
                        options={INVENTION_SORT_LABEL}
                      />
                    </>,
                  )}
                  <InventionList inventions={inventions} listUrl={listUrl} />
                  {data.inventions.length === 0 && none("inventions")}
                  {pager(data.inventions.length)}
                </>
              ) : (
                <>
                  {toolbar(
                    { q: "" },
                    <SearchField label="Search name or CWID" placeholder="e.g. a name" value={params.q} />,
                  )}
                  <PeopleTable
                    people={people}
                    inventions={personInventions}
                    papersHref={(cwid) => qs({ view: "publications", sort: "inventions", q: "", people: [cwid] })}
                    inventionsHref={(cwid) => qs({ view: "inventions", inventionSort: "recent", q: "", people: [cwid] })}
                    listUrl={listUrl}
                    footer={personFooter}
                    bibliometrics={bibliometrics}
                  />
                  {data.people.length === 0 && none("people")}
                  {pager(data.people.length)}
                </>
              )}
            </ReportCard>
            <p className="text-muted-foreground max-w-[760px] text-xs" role="note" data-testid="patent-citations-sources">
              {PATENT_SOURCES} Showing at most {INVENTIONS_SHOWN} citing inventions per paper.
            </p>
          </div>
        </ReportLayout>
      </CountPanelProvider>
    ),
  };
}
