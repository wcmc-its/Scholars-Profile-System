/**
 * Report 27 — "Downstream reach" body. Report 24's shell (`ReportLayout`,
 * `CitationRail`, `ReportCard`), tabs (`ReportTab`), tables (`TH` / `TD`) for
 * Citing documents and People, pager and export button, the neutral stage tag
 * (report 26's `StageTag`) and the public publication modal.
 *
 * The header (spec F2): the scope line (the subtitle: every active filter in
 * plain text), the headline rate (the first reach group's share), the reach
 * bar and its legend, the cited-by filters, and the years behind a
 * disclosure. The Publications tab (spec F3): one row per paper, grouped by
 * reach group, with count chips that list the paper's citing documents in
 * the row.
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
 *   - The Shared reach tab (`downstream-reach-shared.tsx`) carries no count,
 *     and is loaded only when open; each pair's numbers open their lists in
 *     the row. While it lists pairs, the header's Cited by chips count the
 *     pairs sharing each type (the list each opens), not papers.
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
import {
  AtLeastOneChecklist,
  AuthorList,
  PaperTitle,
  RowCitations,
  ScopeLine,
} from "@/components/edit/reports/downstream-reach-client";
import { loadSharedTab, SharedReachPanel } from "@/components/edit/reports/downstream-reach-shared";
import { RailSection, ReportCard, ReportLayout } from "@/components/edit/reports/report-ui";
import { PubTitle } from "@/components/publication/pub-html";
import { PublicationModalProvider } from "@/components/publication/publication-modal";
import { StageTag } from "@/components/edit/reports/translational-portfolio-body";
import { Button } from "@/components/ui/button";
import { loadDataQualityFacets, type DataQualityFacets } from "@/lib/api/data-quality";
import { db } from "@/lib/db";
import { bibliometricsHref, loadBibliometricsAccess } from "@/lib/edit/bibliometrics-access";
import { SHARED_REACH_RULE } from "@/lib/edit/downstream-reach-shared";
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
  peopleKey,
  reachLinks,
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
const PAIRS: [string, string] = ["pair", "pairs"];
const PUBLICATIONS: [string, string] = ["publication", "publications"];

/** A reach group's colour: the first group navy, reviews-only gray, not cited the empty track. */
const GROUP_FILL: Record<ReachGroup, string> = {
  reach: "bg-apollo-slate",
  reviews: "bg-muted-foreground/45",
  none: "bg-apollo-surface-2 border border-apollo-border",
};

/** A zero: a dash, with the number for a screen reader (report 24's cell). */
function Dash() {
  return (
    <span className="text-muted-foreground/70">
      <span aria-hidden>–</span>
      <span className="sr-only">0</span>
    </span>
  );
}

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
          {params.q && <input type="hidden" name="q" value={params.q} />}
          {params.pmid && <input type="hidden" name="pmid" value={params.pmid} />}
          {params.docs.map((d) => (
            <input key={d} type="hidden" name="doc" value={d} />
          ))}
          {params.showAll && <input type="hidden" name="show" value="all" />}
          {params.view === "shared" && params.minShared !== 1 && (
            <input type="hidden" name="min" value={params.minShared} />
          )}
          {params.view === "shared" && params.focus && (
            <>
              <input type="hidden" name="focus" value={params.focus} />
              {/* The Person filter the name was clicked under: a new one drops the focus. */}
              <input type="hidden" name="fp" value={peopleKey(params.people)} />
            </>
          )}
          {params.view === "shared" && params.pairSort && <input type="hidden" name="psort" value={params.pairSort} />}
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
  const loadingData = loadReach(params, { views: [view], limit: REACH_PAGE_SIZE, offset });
  const [facets, areas, data, shared, baseline] = await Promise.all([
    loadDataQualityFacets(db.read),
    loadReachAreas(),
    loadingData,
    // Only when its tab is open, and only under the ceiling, which reads the
    // headline's first reach group: no pair query runs otherwise.
    view === "shared" ? loadingData.then((d) => loadSharedTab(params, d.groups.reach, offset, REACH_PAGE_SIZE)) : null,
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
    view === "people" ? people.map((r) => r.cwid) : [],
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
  const clearHref = href(reachQueryString(params, { cby: null, grp: null, sort: "reach", showReviews: false }));
  // The Cited by chips count pairs on the Shared reach tab while it lists
  // them; else (and on every other tab) papers, opening them on Publications.
  const pairChips = view === "shared" && shared?.status === "ok" ? shared.byType : null;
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
        })}`}
      />,
    );
  }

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
              {view === "shared" && shared?.status !== "types"
                ? "Publications, Citing documents, People, Shared reach and Criteria sheets"
                : "Publications, Citing documents, People and Criteria sheets"}
              {data.pubTotal > REACH_LIST_CAP && " · Publications lists the first rows only; the Criteria sheet says how many"}
              {docsTooWide(data.pubTotal) &&
                " · Citing documents is not listed for a selection this wide; the Criteria sheet says so"}
              {shared?.status === "wide" &&
                " · Shared reach is not listed for a selection this wide; the Criteria sheet says so"}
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
            <div className="flex flex-wrap items-center gap-2.5" role="group" aria-label={pairChips ? "Filter Shared reach pairs by citing type" : "Filter Publications by citing type"} data-testid={`${TEST}-cited-by`}>
              <span className="text-muted-foreground text-[13px]">Cited by</span>
              {REACH_TYPE_ORDER.filter((t) => types.includes(t)).map((t) => {
                const on = params.cby === t;
                // On Shared reach the chip counts the pairs its link lists; on
                // every other tab, the papers that type cited (Publications).
                const n = pairChips ? (pairChips[t] ?? 0) : data.typePapers[t];
                return (
                  <Link
                    key={t}
                    href={on ? clearHref : pairChips ? href(reachQueryString(params, { cby: t })) : href(links.citedBy(t))}
                    aria-current={on ? "true" : undefined}
                    aria-label={
                      pairChips
                        ? `${on ? "Showing" : "Show"} the ${noun(n, PAIRS)} sharing ${REACH_TYPE_NOUN[t][1]}`
                        : `${on ? "Showing" : "Show"} the ${noun(n, PAPERS)} ${REACH_TYPE_CITED[t]}`
                    }
                    title={REACH_TYPE_DEFINITION[t]}
                    className={cn(
                      "inline-flex min-h-8 items-center rounded-full border px-3 py-1 text-[13px]",
                      on ? "bg-apollo-slate border-apollo-slate text-white" : "border-apollo-border bg-background hover:border-apollo-slate",
                    )}
                    data-testid={`${TEST}-cited-by-${t}`}
                  >
                    {REACH_TYPE_NOUN[t][1]}
                    <b className={cn("ml-1 font-semibold tabular-nums", on ? "text-white" : "text-apollo-slate")}>{n.toLocaleString()}</b>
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
              {tab("documents", "Citing documents", data.docTotal)}
              {tab("people", "People", data.peopleTotal)}
              {tab("shared", "Shared reach", null)}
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
            ) : view === "shared" && shared ? (
              <SharedReachPanel
                tab={shared}
                params={params}
                basePath={basePath}
                href={href}
                pageSize={REACH_PAGE_SIZE}
                names={names}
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
                ["Shared reach tab", SHARED_REACH_RULE],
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
