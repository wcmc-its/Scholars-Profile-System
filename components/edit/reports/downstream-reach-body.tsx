/**
 * Report 27 — "Downstream reach" body. Report 24's shell (`ReportLayout`,
 * `CitationRail`, `ReportCard`), tabs (`ReportTab`), pager and export button,
 * the neutral stage tag (report 26's `StageTag`) and the public publication
 * modal. Every tab lists rows, not tables (spec F3, G1, G2).
 *
 * The header (spec F2): the scope line (the subtitle: every active filter in
 * plain text), the headline rate (the first reach group's share), the reach
 * bar and its legend, the cited-by filters, and the years behind a
 * disclosure. The Publications tab (spec F3): one row per paper, grouped by
 * reach group, with count chips that list the paper's citing documents in
 * the row. The Citing documents tab (spec G1): rows grouped by type, the
 * systematic reviews folded, each with a "Cites" line naming the WCM papers
 * it cites. The People tab (spec G2): one row per person, the share of their
 * papers in scope cited beyond reviews, and chips that list their papers of
 * a type in the row (the `person-papers` route).
 *
 * THE RULE (plan, "The rule this plan is built on"): no number without a link
 * to the paged list of exactly the records it counts.
 *   - The headline, the legend, the cited-by filters, the group headers, the
 *     folded reviews bar and the year strip link to the Publications view
 *     under the query string they were counted with (`reachLinks`).
 *   - A row's count chip is a button that lists that paper's citing documents
 *     of the type in the row (the `paper-docs` route, the same list as the
 *     Citing documents view filtered to the paper and type, which the list
 *     links to); "Show all N" lists every type.
 *   - A Citing documents group header and the folded reviews bar link to
 *     that type's documents alone; a row's "Cites" names each paper, a link
 *     to it alone on Publications, and its "all N" opens the Publications
 *     view filtered to that document.
 *   - A People row's papers in scope, papers cited beyond reviews and each
 *     chip open the Publications view filtered to that person (first or
 *     senior author): every paper in scope, the first reach group, or the
 *     cited-by filter of that type, which the chip's in-row list matches.
 *   - The header's cited-by filters apply on the open tab (spec G); their
 *     count is the papers that type cited, as on Publications. The reach bar
 *     legend switches to Publications.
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
 * Filters, search, sort, the cited-by and group filters, tab and page are the
 * URL: every toggle here is a link, and works without JS. Parser, access
 * scope, loaders, chips and the workbook live in
 * `lib/edit/downstream-reach-report.ts`; the download route
 * (`/api/edit/reports/downstream-reach`) takes the same query string.
 */
import { Fragment, type ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Download } from "lucide-react";

import { FiltersSheet } from "@/components/edit/filters-sheet";
import {
  CitationRail,
  ExternalLink,
  LINK,
  Pager,
  personCardFooter,
  PubMeta,
  ReportTab,
  SearchField,
  SELECT,
  SortSelect,
  summarize,
  Toolbar,
  toSearchParams,
  type PersonFooter,
} from "@/components/edit/reports/citation-report-parts";
import {
  AtLeastOneChecklist,
  AuthorList,
  PaperTitle,
  PersonChips,
  ReachPersonName,
  RowCitations,
  ScopeLine,
} from "@/components/edit/reports/downstream-reach-client";
import {
  ConnectionsPanel,
  connectionsPageCwids,
  loadConnectionsPage,
} from "@/components/edit/reports/downstream-reach-connections";
import { RailSection, ReportCard, ReportLayout } from "@/components/edit/reports/report-ui";
import { PubTitle } from "@/components/publication/pub-html";
import { PublicationModalProvider } from "@/components/publication/publication-modal";
import { StageTag } from "@/components/edit/reports/translational-portfolio-body";
import { Button } from "@/components/ui/button";
import { loadDataQualityFacets, type DataQualityFacets } from "@/lib/api/data-quality";
import { db } from "@/lib/db";
import { bibliometricsHref, loadBibliometricsAccess } from "@/lib/edit/bibliometrics-access";
import {
  docsTooWide,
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
  REACH_DOCS_NARROW_HINT,
  REACH_DOCS_PAPER_CEILING,
  REACH_GROUP_RULE,
  REACH_LIST_CAP,
  REACH_OWN_WORK_RULE,
  REACH_PAGE_SIZE,
  REACH_PEOPLE_RULE,
  REACH_PEOPLE_SORT_LABEL,
  REACH_PEOPLE_SORT_ORDER,
  REACH_SHARE_MIN_PAPERS,
  REACH_REVIEW_RULE,
  REACH_SORT_LABEL,
  REACH_SORT_ORDER,
  REACH_SOURCES,
  REACH_STAGE_RULE,
  REACH_TYPE_CITED,
  REACH_TYPE_DEFINITION,
  REACH_TYPE_LABEL,
  REACH_TYPE_NOUN,
  REACH_TYPE_ORDER,
  REACH_TYPES,
  REACH_WINDOWS,
  reachAuthorList,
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
  reachTotal,
  reachTypeCount,
  reachWindowCutoff,
  reachWindowLabel,
  reachYoungParams,
  resolveReachParams,
  STAGE_ANY,
  STAGE_KEYS,
  stageKeyLabel,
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
  type ReachType,
} from "@/lib/edit/downstream-reach-report";
import { unitLabels } from "@/lib/edit/person-filter";
import { fiscalLabel, loadPersonNames, UNKNOWN_PERSON, yearSpan } from "@/lib/edit/policy-citations-report";
import { formatRoleCategory } from "@/lib/role-display";
import type { AdminReportProps, ReportRender } from "@/lib/edit/report-registry";
import { cn, htmlToPlainText } from "@/lib/utils";

/** The headline rate: big, and a link like every count. */
const BIG = "text-[40px] leading-none font-bold tracking-[-0.02em] tabular-nums";
const RAIL_LEGEND = "mb-1.5 p-0 text-[13px] font-medium";
const TEST = "downstream-reach";

const noun = (n: number, [one, many]: readonly [string, string]) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const PAPERS: [string, string] = ["paper", "papers"];
const PUBLICATIONS: [string, string] = ["publication", "publications"];

/** A reach group's colour: the first group navy, reviews-only gray, not cited the empty track. */
const GROUP_FILL: Record<ReachGroup, string> = {
  reach: "bg-apollo-slate",
  reviews: "bg-muted-foreground/45",
  none: "bg-apollo-surface-2 border border-apollo-border",
};

export type ScopeItem = { text: string; title: string; removeHref?: string };

const POSITIONS = ["first", "last", "middle"] as const;

/** "a, b or c". */
const listJoin = (xs: readonly string[]) =>
  xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} or ${xs[xs.length - 1]}`;
/** A label in running text: "Full-time faculty" → "full-time faculty", "MD students" kept. */
const inline = (s: string) => (/^\p{Lu}\p{Ll}/u.test(s) ? s[0].toLowerCase() + s.slice(1) : s);
/** One value by name, several as the first and how many more: "Medicine and 2 more org units". */
const several = (vs: readonly string[], [one, many]: readonly [string, string]) =>
  vs.length === 1 ? vs[0] : `${vs[0]} and ${vs.length - 1} more ${vs.length === 2 ? one : many}`;

/**
 * The scope line's items (spec F2): one per active filter, in plain words
 * ("Example Person · first or last author · full-time faculty · published
 * 2020 or later"). A checkbox group is named only when it is narrower than
 * every option (spec E2). A filter with several values is summarized ("3
 * people", "Medicine and 2 more org units"); its `title` has them all. The
 * filters the rail has no control for (a paper, a citing document) carry a
 * link that removes them.
 */
export function reachScopeItems(
  p: ReachParams,
  { units, people, areas }: { units: ReadonlyMap<string, string>; people: ReadonlyMap<string, string>; areas: ReadonlyMap<string, string> },
  href: (q: string) => string,
): ScopeItem[] {
  const out: ScopeItem[] = [];
  const add = (text: string, title: string, removeQuery?: string) =>
    out.push({ text, title, ...(removeQuery ? { removeHref: href(removeQuery) } : {}) });
  const unit = (u: string) => units.get(u) ?? u;
  if (p.scope !== null) {
    const v = p.scope.map(unit);
    add(`within ${several(v, ["unit", "units"])}`, `Your units: ${v.join("; ")}`);
  }
  if (p.people.length > 0) {
    const v = p.people.map((c) => people.get(c) ?? `${UNKNOWN_PERSON} (${c})`);
    add(v.length === 1 ? v[0] : v.length === 2 ? `${v[0]} and ${v[1]}` : `${v.length} people`, `People: ${v.join("; ")}`);
  }
  const positions = POSITIONS.filter((k) => p.positions.includes(k));
  if (positions.length > 0 && positions.length < POSITIONS.length) {
    add(`${listJoin(positions)} author`, `Author position: ${listJoin(positions)}`);
  }
  if (p.types.length > 0) {
    const v = p.types.map((t) => formatRoleCategory(t) ?? t);
    add(v.length === 1 ? inline(v[0]) : `${v.length} person types`, `Person types: ${v.join("; ")}`);
  }
  const unitGroups: [(u: string) => boolean, string, readonly [string, string]][] = [
    [(u) => u.startsWith("dept:") || u.startsWith("div:"), "Org units", ["org unit", "org units"]],
    [(u) => u.startsWith("center:"), "Centers", ["center", "centers"]],
    [(u) => u.startsWith("inst:"), "Primary institutions", ["primary institution", "primary institutions"]],
  ];
  for (const [inGroup, label, nouns] of unitGroups) {
    const v = p.units.filter(inGroup).map(unit);
    if (v.length > 0) add(several(v, nouns), `${label}: ${v.join("; ")}`);
  }
  const published = yearSpan(p.from, p.to, fiscalLabel(p));
  if (published) add(`published ${published}`, `Published: ${published}`);
  if (p.stages.length > 0) {
    add(
      `stage ${p.stages.map((k) => (k === "none" ? "no stage" : k)).join(", ")}`,
      `Stage of the cited paper: ${p.stages.map(stageKeyLabel).join("; ")}`,
    );
  }
  if (p.area) {
    const a = areas.get(p.area) ?? p.area;
    add(a, `Research area: ${a}`);
  }
  if (p.ctypes.length > 0) {
    const v = REACH_TYPES.filter((t) => p.ctypes.includes(t)).map((t) => REACH_TYPE_LABEL[t]);
    add(`citing types: ${v.map(inline).join(", ")}`, `Citing types: ${v.join("; ")}`);
  }
  if (p.includeOwn) add("including the authors' own work", "Authors' own work: counted");
  if (p.window !== null) {
    add(`citations within ${p.window} years`, `Cited within ${p.window} years of publication`);
  }
  if (p.pmid) add(`paper PMID ${p.pmid}`, `Paper: PMID ${p.pmid}`, reachQueryString(p, { pmid: null }));
  for (const id of p.docs) {
    const ref = p.docRefs?.find((r) => r.id === id);
    const title = ref ? htmlToPlainText(ref.title, 80) : "Unknown citing document";
    add(`cited by \u201c${title}\u201d`, `Cited by: ${title}`, reachQueryString(p, { docs: p.docs.filter((d) => d !== id) }));
  }
  if (p.showAll) add("every publication in scope, cited or not", "Listing: every publication in scope");
  return out;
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
          {params.cby && <input type="hidden" name="cby" value={params.cby} />}
          {params.grp && <input type="hidden" name="grp" value={params.grp} />}
          {params.showReviews && <input type="hidden" name="rev" value="1" />}
          <input type="hidden" name="dsort" value={params.docSort} />
          {params.peopleSort !== "beyond" && <input type="hidden" name="psort" value={params.peopleSort} />}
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
 *  modal), the metadata line with the stage when one is assigned and the
 *  authors as text, the count chips, and the citing-document line. */
function PubRowView({
  r,
  types,
  hot,
  hidden,
  docsHref,
  endpoint,
  onePerson,
}: {
  r: ReachPubRow;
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
  const staged = r.stage !== "none";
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
          extra={
            staged || authors.length > 0 ? (
              <>
                {r.stage !== "none" && (
                  <span data-testid="pub-row-stage">
                    <StageTag stage={r.stage} />
                  </span>
                )}
                {staged && authors.length > 0 && " · "}
                {authors.length > 0 && <AuthorList authors={authors} />}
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
        notable={r.notable ? <NotableContent doc={r.notable} /> : null}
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

/** A People row (spec G2): the name (linked to the full bibliometrics report
 *  when the viewer may open it), org unit, person type unless the scope names
 *  one, CWID and papers in scope; at the right the share cited beyond reviews
 *  (the count alone under `REACH_SHARE_MIN_PAPERS` in scope), "N of M", and a
 *  three-part bar as in the header; then the "Papers cited by" chips. */
function PersonRowView({
  r,
  types,
  hot,
  showType,
  bibliometrics,
  footer,
  links,
  href,
}: {
  r: ReachPersonRow;
  types: readonly ReachType[];
  hot: ReachType | null;
  showType: boolean;
  bibliometrics: string | null;
  footer: PersonFooter;
  links: ReturnType<typeof reachLinks>;
  href: (q: string) => string;
}) {
  const share = reachPersonShare(r);
  const reviewsOnly = r.papers - r.beyond;
  const width = (n: number) => `${(n / Math.max(1, r.scope)) * 100}%`;
  const scopeLink = (
    <Link href={href(links.personScope(r.cwid))} aria-label={`${noun(r.scope, PAPERS)} by ${r.name} in scope`} className={LINK}>
      {r.scope.toLocaleString()}
    </Link>
  );
  const beyondLink = (className: string) => (
    <Link
      href={href(links.personBeyond(r.cwid))}
      aria-label={`${noun(r.beyond, PAPERS)} by ${r.name} cited beyond reviews`}
      className={className}
    >
      {r.beyond.toLocaleString()}
    </Link>
  );
  const chips = REACH_TYPE_ORDER.filter((t) => types.includes(t) && r[t] > 0).map((t) => {
    const q = links.personCitedBy(r.cwid, t);
    return {
      type: t,
      label: REACH_TYPE_NOUN[t][1],
      count: r[t],
      openHref: href(q),
      endpoint: `/api/edit/reports/downstream-reach/person-papers?${q}`,
    };
  });
  return (
    <article
      className="border-apollo-border grid grid-cols-[minmax(0,1fr)_110px] items-start gap-x-6 gap-y-2 border-b px-4 py-3.5 sm:grid-cols-[minmax(0,1fr)_200px]"
      data-testid={`${TEST}-person-row`}
    >
      <div className="min-w-0">
        <div className="text-[14.5px] font-semibold">
          <ReachPersonName cwid={r.cwid} name={r.name} href={bibliometrics} footer={footer(r.cwid)} testId={`${TEST}-person-name`} />
        </div>
        <div className="text-muted-foreground mt-px text-[12.5px]">
          {[r.orgUnit, showType ? r.personType : null].filter(Boolean).join(" · ")}
          {(r.orgUnit || (showType && r.personType)) && " · "}
          <span className="font-mono" data-not-a-count>
            {r.cwid}
          </span> · {scopeLink} {r.scope === 1 ? "paper" : "papers"} in scope
        </div>
      </div>
      <div className="text-right">
        {share !== null ? (
          <b className="text-apollo-slate block text-[22px] leading-none font-semibold tabular-nums">
            {reachShare(r.beyond, r.scope)}
          </b>
        ) : (
          beyondLink("text-apollo-slate block text-[22px] leading-none font-semibold tabular-nums hover:underline")
        )}
        <span className="text-muted-foreground mt-1 block text-xs">
          {share !== null ? (
            <>
              {beyondLink(LINK)} of {scopeLink} cited beyond reviews
            </>
          ) : (
            <>
              {r.beyond === 1 ? "paper" : "papers"} cited beyond reviews (under{" "}
              <span data-not-a-count>{REACH_SHARE_MIN_PAPERS}</span> in scope, no share)
            </>
          )}
        </span>
        <div
          role="img"
          aria-label={`${noun(r.beyond, PAPERS)} cited beyond reviews, ${reviewsOnly.toLocaleString()} cited only by systematic reviews, ${(r.scope - r.papers).toLocaleString()} not cited downstream, of ${r.scope.toLocaleString()} in scope`}
          className="bg-apollo-surface-2 mt-1.5 ml-auto flex h-2 w-full overflow-hidden rounded-[2px]"
          data-testid={`${TEST}-person-bar`}
        >
          <span className={cn("block h-full", GROUP_FILL.reach)} style={{ width: width(r.beyond) }} />
          <span className={cn("block h-full", GROUP_FILL.reviews)} style={{ width: width(reviewsOnly) }} />
        </div>
      </div>
      {chips.length > 0 && (
        <div className="col-span-2">
          <PersonChips chips={chips} hot={hot} name={r.name} />
        </div>
      )}
    </article>
  );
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
    loadReach(params, { views: [view], limit: REACH_PAGE_SIZE, offset, docCites: true }),
    // Only when its tab is open: no Connections query runs for another view.
    view === "connections" ? loadConnectionsPage(params, offset, REACH_PAGE_SIZE) : null,
    // A research area or unit set: the same figure without them (spec D3).
    loadReachBaseline(params),
  ]);
  const people = (data.people ?? []).slice(offset, offset + REACH_PAGE_SIZE);
  const pagePmids = data.pubs.map((r) => r.pmid);
  const [pubs, hidden, docs, names] = await Promise.all([
    withReachPublicationDetails(params, data.pubs),
    // Papers the public modal will not open at all: a plain title.
    loadModalHidden(pagePmids),
    withReachDocDetails(data.docs),
    loadPersonNames(params, data.people ?? []),
  ]);
  // One decision for everyone named on this page, not one per row.
  const mayOpenBibliometrics = await loadBibliometricsAccess(
    view === "people" ? people.map((r) => r.cwid) : view === "connections" ? connectionsPageCwids(connections) : [],
  );
  const labels = unitLabels(facets);
  const areaLabel = new Map(areas.map((a) => [a.id, a.label]));
  const href = (q: string) => `${basePath}?${q}`;
  const scope = reachScopeItems(params, { units: labels, people: names, areas: areaLabel }, href);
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
      sort: "reach",
      showReviews: false,
      ...(params.cby && params.peopleSort === params.cby ? { peopleSort: "beyond" as const } : {}),
    }),
  );
  const filtered = params.cby !== null || params.grp !== null;
  const showing = params.cby
    ? `papers cited by ${REACH_TYPE_NOUN[params.cby][1]}`
    : params.grp
      ? `papers ${groupName(params.grp).toLowerCase()}`
      : null;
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
            {groupName(g)}
          </h3>
          <span className="text-muted-foreground text-[13px]">
            {groupLink(g, groups[g], LINK)} {groups[g] === 1 ? "paper" : "papers"}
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
    reviewsTicked &&
    types.some((t) => t !== "review") &&
    docTypes.review > 0 &&
    offset + REACH_PAGE_SIZE >= (data.docTotal ?? 0);
  const docsBeforeReviews = docTypes ? reachTotal(docTypes, types.filter((t) => t !== "review")) : 0;
  const docList: ReactNode[] = [];
  let prevType: ReachType | null = null;
  for (const d of docs) {
    if (!params.cby && docTypes && d.type !== prevType) {
      const n = docTypes[d.type];
      docList.push(
        <div
          key={`type-${d.type}`}
          className="bg-apollo-surface-2/50 border-apollo-border flex flex-wrap items-baseline justify-between gap-2 border-b px-4 pt-4 pb-2"
          data-testid={`${TEST}-doc-group-${d.type}`}
        >
          <h3 className="m-0 text-[14.5px] font-semibold">{REACH_TYPE_LABEL[d.type]}</h3>
          <span className="text-muted-foreground text-[13px]">
            <Link href={href(links.docType(d.type))} aria-label={`${reachTypeCount(d.type, n)}, listed alone`} className={LINK}>
              {n.toLocaleString()}
            </Link>{" "}
            {n === 1 ? "document" : "documents"}
            {d.type === "review" && params.showReviews && types.some((t) => t !== "review") && (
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
  // Sort by (spec G2): papers cited beyond reviews, the share, the ticked types in the type order, the name.
  const peopleSortOptions = Object.fromEntries(
    REACH_PEOPLE_SORT_ORDER
      .filter((k) => !(REACH_TYPES as readonly string[]).includes(k) || types.includes(k as ReachType))
      .map((k) => [k, REACH_PEOPLE_SORT_LABEL[k]]),
  ) as Record<ReachPeopleSort, string>;

  return {
    // The scope line (spec F2): the one summary of the filters, which change in the rail.
    subtitle: <ScopeLine items={scope} testId={`${TEST}-scope-line`} />,
    // The title row (spec F2): Export, and a ⋯ menu with the export's sheets
    // so their note adds no height. Visibility and Edit details stay in the
    // shared header (`ReportHeader`), which every report uses.
    aside: (
      <div className="flex items-center gap-1.5">
        <Button asChild variant="apollo" size="sm">
          <a
            href={`/api/edit/reports/downstream-reach?${reachQueryString(params, { q: "", showReviews: true })}`}
            data-testid={`${TEST}-download`}
          >
            <Download className="size-4" aria-hidden />
            Export
          </a>
        </Button>
        <details className="relative" data-testid={`${TEST}-export-menu`}>
          <summary
            className="hover:bg-apollo-surface-2 flex size-8 cursor-pointer list-none items-center justify-center rounded-md text-lg leading-none [&::-webkit-details-marker]:hidden"
            aria-label="What the export holds"
          >
            <span aria-hidden>⋯</span>
          </summary>
          <div className="bg-background border-apollo-border absolute top-full right-0 z-20 mt-1 w-72 rounded-md border p-3 text-left shadow-md">
            <span className="text-muted-foreground text-xs" data-testid={`${TEST}-download-note`}>
              {connections?.status === "lists" || connections?.status === "pairs"
                ? "Publications, Citing documents, People, Connections and Criteria sheets"
                : "Publications, Citing documents, People and Criteria sheets"}
              {data.pubTotal > REACH_LIST_CAP && " · Publications lists the first rows only; the Criteria sheet says how many"}
              {docsTooWide(data.pubTotal) &&
                " · Citing documents is not listed for a selection this wide; the Criteria sheet says so"}
            </span>
          </div>
        </details>
      </div>
    ),
    main: (
      <ReportLayout rail={rail}>
        <div className="flex min-w-0 flex-col gap-4 text-sm">
          <div className="lg:hidden">
            <FiltersSheet activeCount={scope.length} testId={`${TEST}-filters-sheet-trigger`}>
              {rail}
            </FiltersSheet>
          </div>
          {/* The headline (spec F2): the first reach group's share, every number a link to its list. */}
          <section className="flex flex-col gap-2" aria-label="Headline" data-testid={`${TEST}-headline`}>
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              {phrase ? (
                <Link
                  href={href(links.group("reach"))}
                  aria-label={`${reachShare(groups.reach, data.scopeTotal)}: ${noun(groups.reach, PUBLICATIONS)} ${groupName("reach").toLowerCase()}`}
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
                      aria-label={`${noun(data.scopeTotal, PUBLICATIONS)} in scope, cited or not`}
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
            <p className="text-muted-foreground m-0 text-[13px]" data-testid={`${TEST}-rate-sub`}>
              {[
                phrase ? (
                  <Fragment key="reach">
                    {groupLink("reach", groups.reach, LINK, `${TEST}-reach-count`)} {groups.reach === 1 ? "paper" : "papers"}
                  </Fragment>
                ) : null,
                phrase && baseline ? (
                  <span key="baseline" data-testid={`${TEST}-baseline`}>
                    {reachBaselineLabel(params)}: <strong className="text-foreground">{reachShare(baseline.reach, baseline.scope)}</strong> (
                    <Link
                      href={href(baselineLinks.group("reach"))}
                      aria-label={`${noun(baseline.reach, PUBLICATIONS)} ${groupName("reach").toLowerCase()}, any research area or unit`}
                      className={LINK}
                    >
                      {baseline.reach.toLocaleString()}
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
                  </span>
                ) : null,
                reviewsTicked ? (
                  <Fragment key="reviews">
                    {groupLink("reviews", groups.reviews, LINK, `${TEST}-reviews-count`)}{" "}
                    {phrase ? "more " : ""}cited only by systematic reviews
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
                  const on = params.grp === g;
                  return (
                    <Link
                      key={g}
                      href={on ? clearHref : href(links.group(g))}
                      aria-current={on ? "true" : undefined}
                      aria-label={`${on ? "Showing" : "Show"} the ${noun(groups[g], PAPERS)} ${groupName(g).toLowerCase()}`}
                      className={cn(
                        "flex items-center gap-1.5 rounded-[7px] border px-2 py-1 text-[13px]",
                        on ? "border-apollo-slate bg-background text-foreground" : "text-muted-foreground hover:border-apollo-border border-transparent",
                      )}
                      data-testid={`${TEST}-legend-${g}`}
                    >
                      <Swatch g={g} />
                      {reachGroupShort(g, types)}{" "}
                      <b className="text-foreground font-semibold tabular-nums">{groups[g].toLocaleString()}</b>
                    </Link>
                  );
                })}
            </div>
            <div className="flex flex-wrap items-center gap-2.5" role="group" aria-label="Filter Publications by citing type" data-testid={`${TEST}-cited-by`}>
              <span className="text-muted-foreground text-[13px]">Cited by</span>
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
                          <Link
                            href={href(yearLinks.group("reach"))}
                            aria-label={`${noun(y.reach, PUBLICATIONS)} from ${y.year} ${groupName("reach").toLowerCase()}`}
                            className={LINK}
                          >
                            {y.reach.toLocaleString()}
                          </Link>{" "}
                          of{" "}
                          <Link href={href(yearLinks.scope())} aria-label={`${noun(y.scope, PUBLICATIONS)} from ${y.year} in scope`} className={LINK}>
                            {y.scope.toLocaleString()}
                          </Link>
                          )
                          {reviewsTicked && y.reviews > 0 && (
                            <>
                              {" · "}
                              <Link
                                href={href(yearLinks.group("reviews"))}
                                aria-label={`${noun(y.reviews, PUBLICATIONS)} from ${y.year} cited only by systematic reviews`}
                                className={LINK}
                              >
                                {y.reviews.toLocaleString()}
                              </Link>{" "}
                              reviews only
                            </>
                          )}
                        </span>
                      </Fragment>
                    );
                  })}
                </div>
              </details>
            )}
          </section>
          <ReportCard className="overflow-hidden p-0 sm:p-0">
            <nav className="border-apollo-border flex flex-wrap gap-x-5 gap-y-1 border-b px-4" aria-label="Report views">
              {tab("publications", "Publications", data.pubTotal)}
              {tab("documents", "Citing documents", data.docAll)}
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
                          aria-label={`${noun(groups.reviews, PAPERS)} cited only by systematic reviews`}
                          className="font-semibold hover:underline"
                        >
                          {noun(groups.reviews, PAPERS)} cited only by systematic reviews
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
                <div data-testid={`${TEST}-people`}>
                  {people.map((r) => (
                    <PersonRowView
                      key={r.cwid}
                      r={r}
                      types={types}
                      hot={params.cby}
                      showType={params.types.length !== 1}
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
                      ? "No people match the search."
                      : params.cby
                        ? `No one listed has a first- or senior-author paper ${REACH_TYPE_CITED[params.cby]}.`
                        : `No scholar has ${MIN_REACH_PAPERS} or more first- or senior-author papers cited downstream for this combination.`}
                  </p>
                )}
                {pager((data.people ?? []).length)}
              </>
            )}
          </ReportCard>
          {/* The method, one entry per term (spec Smaller fixes); the type entries are the cited-by filters' titles. */}
          <details className="text-muted-foreground max-w-[760px] text-[13px]" data-testid={`${TEST}-how-counted`}>
            <summary className="text-apollo-slate w-fit cursor-pointer hover:underline">How these numbers are counted</summary>
            <dl className="mt-2 grid gap-x-4 gap-y-2 sm:grid-cols-[180px_1fr]">
              {[
                ["This report", REACH_DEFINITION],
                ["Cited downstream", `${REACH_COUNTING_RULE} Every number opens the list of what it counts.`],
                ["Reach groups", REACH_GROUP_RULE],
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
