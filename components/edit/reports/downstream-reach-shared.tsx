/**
 * Report 27's Shared reach tab (spec G3; `lib/edit/downstream-reach-shared.ts`
 * holds the rule): pairs of scholars who never wrote together whose papers
 * are cited by the same clinical studies, trials, guidelines or patents. It
 * replaced the Connections tab.
 *
 * THE RULE: every number opens its list.
 *   - A pair's shared count, and "Show all N", open every shared document of
 *     the counted types in the row; each type chip opens that type's; the
 *     dashed "also N systematic reviews" chip opens the shared reviews (shown,
 *     not counted). Each list's length is the number on its control.
 *   - The pager's total is the listed pairs. No tab or heading carries a count.
 *   - On this tab the header's Cited by chips count pairs, not papers
 *     (`byType`): each is the length of the list its link opens.
 *   - A selection too wide to compute shows a message and no pair; its one
 *     number, the papers cited beyond reviews, links to their list.
 *
 * A name is a link that shows that scholar's pairs (`focus`), with them listed
 * first; the "Showing … · Clear" note undoes it (and the cited-by filter; a
 * Person filter is the sidebar's to remove). Threshold, search, Sort by,
 * focus and the cited-by filter are the URL, like every other toggle of the
 * report.
 */
import Link from "next/link";

import {
  ExternalLink,
  LINK,
  Pager,
  Toolbar,
  SearchField,
  SortSelect,
} from "@/components/edit/reports/citation-report-parts";
import { SharedPairToggles } from "@/components/edit/reports/downstream-reach-shared-client";
import {
  REACH_SHARED_MINS,
  REACH_SORT_LABEL,
  REACH_TYPE_NOUN,
  REACH_TYPE_ORDER,
  reachLinks,
  reachQueryString,
  reachTypeCount,
  tickedTypes,
  type ReachPairSort,
  type ReachParams,
  type ReachSharedMin,
  type ReachType,
} from "@/lib/edit/downstream-reach-report";
import {
  listSharedPairs,
  loadSharedPage,
  loadSharedReach,
  SHARED_REACH_PAPER_CEILING,
  sharedAnchors,
  sharedPairSort,
  sharedReachDefinition,
  SHARED_NARROW_HINT,
  sharedReachPapers,
  sharedReachTooWide,
  type SharedDoc,
  type SharedPairRow,
  type SharedPerson,
} from "@/lib/edit/downstream-reach-shared";
import { cn, htmlToPlainText } from "@/lib/utils";

const TEST = "downstream-reach-shared";
const NOTE = "text-muted-foreground px-4 py-3 text-[13px]";

export type SharedTab =
  /** No ticked type but systematic reviews: nothing can be shared. */
  | { status: "types" }
  /** Above `SHARED_REACH_PAPER_CEILING`: not computed. */
  | { status: "wide"; reachPapers: number }
  | {
      status: "ok";
      /** Every listed pair (the pager's total). */
      total: number;
      /** Per ticked type, the pairs listed under the cited-by filter for it:
       *  the header's Cited by chip on this tab, and the length of the list
       *  its link opens. */
      byType: Partial<Record<ReachType, number>>;
      /** This page's rows. */
      rows: SharedPairRow[];
      titles: Map<string, string>;
      people: Map<string, SharedPerson>;
    };

/** Everything one page of the tab shows. `headline`: the header's first reach
 *  group, from which the guard (`sharedReachPapers`) is read before any pair
 *  query runs. */
export async function loadSharedTab(
  p: ReachParams,
  headline: number,
  offset: number,
  limit: number,
): Promise<SharedTab> {
  if (!sharedReachDefinition(tickedTypes(p))) return { status: "types" };
  const reachPapers = await sharedReachPapers(p, headline);
  if (sharedReachTooWide(reachPapers)) return { status: "wide", reachPapers };
  const all = await loadSharedReach(p);
  const listed = listSharedPairs(all, p);
  const byType = Object.fromEntries(
    tickedTypes(p).map((t) => [t, listSharedPairs(all, { ...p, cby: t }).length]),
  );
  const { rows, titles } = await loadSharedPage(listed.slice(offset, offset + limit), p);
  return { status: "ok", total: listed.length, byType, rows, titles, people: all.people };
}

/** "Clinical study · Journal · 2024 · Title", the title linked to the source record. */
function DocLine({ doc }: { doc: SharedDoc }) {
  const parts = [doc.source, doc.facts, doc.type === "trial" ? null : doc.year].filter(
    (x) => x !== null && x !== "",
  );
  const title = htmlToPlainText(doc.title, Number.POSITIVE_INFINITY);
  return (
    <>
      <span className="bg-apollo-surface-2 text-foreground mr-1.5 rounded px-1.5 py-px text-[11.5px] font-medium">
        {doc.kind}
      </span>
      {parts.length > 0 && <span data-not-a-count>{parts.join(" · ")} · </span>}
      <ExternalLink href={doc.url} title={title}>
        {title}
      </ExternalLink>
    </>
  );
}

export function SharedReachPanel({
  tab,
  params,
  basePath,
  href,
  pageSize,
  names,
}: {
  tab: SharedTab;
  params: ReachParams;
  basePath: string;
  href: (q: string) => string;
  pageSize: number;
  /** Names of the Person filter's people (`loadPersonNames`). */
  names: ReadonlyMap<string, string>;
}) {
  const types = tickedTypes(params);
  const qs = (over: Partial<ReachParams>) =>
    href(reachQueryString(params, { view: "shared", ...over }));
  if (tab.status === "types") {
    return (
      <p className={NOTE} data-testid={`${TEST}-types`}>
        Check a citing type other than systematic reviews to see shared reach.
      </p>
    );
  }
  if (tab.status === "wide") {
    return (
      <p className={NOTE} data-testid={`${TEST}-too-wide`}>
        This selection is too wide to find shared reach. It covers{" "}
        <Link
          href={href(reachLinks({ ...params, people: [] }).group("reach"))}
          aria-label={`${tab.reachPapers.toLocaleString()} papers cited beyond systematic reviews in this selection`}
          className={LINK}
        >
          {tab.reachPapers.toLocaleString()}
        </Link>{" "}
        papers cited beyond systematic reviews, and pairs are found for at most{" "}
        {SHARED_REACH_PAPER_CEILING.toLocaleString()}. {SHARED_NARROW_HINT}
      </p>
    );
  }
  const person = (c: string) => tab.people.get(c);
  const nameOf = (c: string) => person(c)?.name ?? names.get(c) ?? c;
  const anchors = sharedAnchors(params);
  const showing = [
    params.focus
      ? `${nameOf(params.focus)}’s shared reach`
      : anchors.length > 0
        ? `pairs with ${anchors.length <= 2 ? anchors.map(nameOf).join(" or ") : `${anchors.length} people`}`
        : null,
    params.cby ? `pairs sharing ${REACH_TYPE_NOUN[params.cby][1]}` : null,
  ].filter(Boolean);
  // Clear undoes a clicked name and the cited-by filter (spec G3). A Person
  // filter the note names stays: it is the sidebar's, removed there.
  const clearHref = params.focus || params.cby ? qs({ focus: null, cby: null }) : null;
  const sortOptions = Object.fromEntries([
    ["shared", "Most shared documents"],
    ...REACH_TYPE_ORDER.filter((t) => t !== "review" && types.includes(t)).map((t) => [
      t,
      REACH_SORT_LABEL[t],
    ]),
  ]) as Record<ReachPairSort, string>;
  // A cited paper opens on Publications: that paper alone, without the Person
  // filter, which may name the other scholar of the pair.
  const paperLinks = (pmids: string[]) =>
    pmids.map((m, i) => (
      <span key={m}>
        {i > 0 && ", "}
        <Link
          href={href(reachLinks({ ...params, people: [], pmid: m }).cited())}
          className={LINK}
          title={`PMID ${m}`}
        >
          {htmlToPlainText(tab.titles.get(m) ?? `PMID ${m}`, 90)}
        </Link>
      </span>
    ));
  const docList = (docs: SharedDoc[], a: string, b: string) => (
    <ul className="m-0 mt-1 flex list-none flex-col gap-1.5 p-0">
      {docs.map((d) => (
        <li key={d.key} className="min-w-0" data-testid={`${TEST}-doc`}>
          <DocLine doc={d} />
          <div className="mt-0.5 pl-2">
            Cites {nameOf(a)}: {paperLinks(d.aPapers)}; {nameOf(b)}: {paperLinks(d.bPapers)}
          </div>
        </li>
      ))}
    </ul>
  );
  const who = (c: string) => {
    const on = params.focus === c;
    return (
      <span className="inline-flex flex-wrap items-baseline gap-x-1.5">
        <Link
          href={qs({ focus: c })}
          aria-current={on ? "true" : undefined}
          aria-label={`Show ${nameOf(c)}’s shared reach`}
          className="text-foreground hover:text-apollo-slate font-semibold hover:underline"
          data-testid={`${TEST}-person`}
        >
          {nameOf(c)}
        </Link>
        {person(c)?.orgUnit && (
          <small className="text-muted-foreground text-xs">{person(c)!.orgUnit}</small>
        )}
      </span>
    );
  };
  return (
    <>
      <p
        className="text-muted-foreground m-0 px-4 pt-3.5 text-[13.5px]"
        data-testid={`${TEST}-definition`}
      >
        {sharedReachDefinition(types)}
      </p>
      <Toolbar
        basePath={basePath}
        query={reachQueryString(params, { view: "shared", q: "", minShared: 1, pairSort: null })}
        testId={`${TEST}-toolbar`}
      >
        <SearchField label="Search name" placeholder="e.g. a name" value={params.q} />
        <label className="text-muted-foreground flex flex-col gap-0.5 text-xs">
          At least
          <select
            name="min"
            defaultValue={params.minShared}
            className="border-apollo-border bg-background text-foreground h-8 rounded-md border px-2 text-sm"
            data-testid={`${TEST}-min`}
          >
            {REACH_SHARED_MINS.map((n: ReachSharedMin) => (
              <option key={n} value={n}>
                {n} shared {n === 1 ? "document" : "documents"}
              </option>
            ))}
          </select>
        </label>
        <SortSelect<ReachPairSort>
          name="psort"
          value={sharedPairSort(params) ?? "shared"}
          options={sortOptions}
        />
        {showing.length > 0 && (
          <p
            className="text-muted-foreground m-0 ml-auto self-center text-[13px]"
            data-testid={`${TEST}-showing`}
          >
            Showing {showing.join(", ")}
            {clearHref && (
              <>
                {" · "}
                <Link href={clearHref} className={LINK}>
                  Clear
                </Link>
              </>
            )}
          </p>
        )}
      </Toolbar>
      <div data-testid={`${TEST}-list`}>
        {tab.rows.map(({ pair: x, groups, example }) => {
          const counted = groups.filter((g) => g.type !== "review");
          const reviews = groups.find((g) => g.type === "review") ?? null;
          const pairName = `${nameOf(x.a)} and ${nameOf(x.b)}`;
          return (
            <SharedPairToggles
              key={x.key}
              testId={`${TEST}-pair`}
              who={
                <>
                  {who(x.a)}
                  <span className="text-muted-foreground" aria-hidden>
                    and
                  </span>
                  {who(x.b)}
                </>
              }
              shared={x.shared}
              sharedAria={`${x.shared.toLocaleString()} shared ${x.shared === 1 ? "document" : "documents"} of ${pairName}`}
              hot={params.cby}
              chips={counted.map((g) => ({
                type: g.type,
                label: reachTypeCount(g.type, g.docs.length),
                aria: `${reachTypeCount(g.type, g.docs.length)} shared by ${pairName}`,
                panel: docList(g.docs, x.a, x.b),
              }))}
              reviews={
                reviews
                  ? {
                      type: "review",
                      label: `also ${reachTypeCount("review", reviews.docs.length)}`,
                      aria: `Also ${reachTypeCount("review", reviews.docs.length)} shared by ${pairName}, not counted`,
                      panel: docList(reviews.docs, x.a, x.b),
                    }
                  : null
              }
              example={example ? <DocLine doc={example} /> : null}
            />
          );
        })}
      </div>
      {tab.total === 0 && (
        <p className={cn(NOTE, "pt-3")} data-testid={`${TEST}-empty`}>
          {params.q ? (
            "No pairs match the search."
          ) : (
            <>
              <b className="text-foreground font-semibold">No pairs at this threshold.</b>{" "}
              {params.minShared > 1 ? "Try “At least 1 shared document”, or widen" : "Widen"} the
              stage or year filters in the sidebar.
            </>
          )}
        </p>
      )}
      <Pager
        page={params.page}
        total={tab.total}
        pageSize={pageSize}
        href={(page) => href(reachQueryString(params, { page }))}
        testId={`${TEST}-pager`}
      />
    </>
  );
}
