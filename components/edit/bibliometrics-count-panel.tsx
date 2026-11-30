/**
 * The Bibliometrics tab's count panel: every count of things on the tab
 * (Summary, tiles, author positions, translational stages, the Downstream
 * reach headline, legend, years and both table columns, the Shared reach box's
 * colleague count) opens its list here, one at a time, in a
 * side panel from the right. Lists run to hundreds of items, so opening one in
 * place would push the page thousands of pixels down, and a modal would hide
 * the table the reader came from.
 *
 * A dialog that is not modal (`aria-modal="false"`): the page behind dims but
 * stays usable, so another count can be clicked straight away and replaces
 * the list. Esc, the close button or a click outside closes it and returns
 * focus to the count. On phones it fills the screen. Lists render (or, for
 * citing documents, load) in pages of `PAGE` as the reader scrolls.
 *
 * Paper rows' own count chips in "Most impactful papers" open inside the row
 * (report 27's `RowCitations`); they are not counts of the tab's scope. So do
 * a Shared reach row's chips (report 27's `SharedPairToggles`), in the box and
 * in the panel alike (`SharedRow`).
 *
 * Report 26 (Translational portfolio) uses the same panel for its counts: the
 * `items` kind lists papers, grants or trials, handed over whole (a scholar's
 * own grants) or loaded a page at a time from `url` (the report's items route).
 */
"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { Download } from "lucide-react";

import { SharedPairToggles } from "@/components/edit/reports/downstream-reach-shared-client";
import { CopyPmid } from "@/components/edit/reports/policy-citations-client";
import { ScholarHoverCard } from "@/components/edit/scholar-hover-card";
import { PubJournal, pubTitleProps } from "@/components/publication/pub-html";
import { usePublicationModal } from "@/components/publication/publication-modal";
import { Button } from "@/components/ui/button";
import { plural } from "@/lib/citations/policy-rollup";
import type { ScholarInvention } from "@/lib/citations/trials-patents";
import {
  CITED_PMIDS_MAX,
  CITING_PAGE_SIZE,
  PANEL_SORT_LABEL,
  PATENTS_DOWNLOAD_LABEL,
  type BibliometricsCitingDoc,
  type BibliometricsDocLine,
  type BibliometricsListPaper,
  type BibliometricsStagePaper,
  type CitingLevel,
  type ImpactKey,
  type PanelSort,
} from "@/lib/edit/bibliometrics";
import type { ScholarSharedDoc, ScholarSharedPaper, ScholarSharedRow } from "@/lib/edit/downstream-reach-entry";
import type { PortfolioItemRow } from "@/lib/edit/translational-portfolio-report";
import { htmlToPlainText, sanitizePubTitle } from "@/lib/utils";

const PATH = "/api/edit/bibliometrics";
const LINK = "text-apollo-slate hover:underline";
/** Items rendered, or citing documents loaded, per page. */
export const PAGE = CITING_PAGE_SIZE;
const PANEL_ID = "bibliometrics-count-panel";
const TITLE_ID = "bibliometrics-count-panel-title";
const SEARCH_DELAY_MS = 250;
/** Articles a "Cites" line names before "and N more". */
const CITES_NAMED = 3;
const FIELD =
  "border-apollo-border-strong bg-apollo-surface min-h-9 rounded-lg border px-2.5 text-sm";
const TAG = "bg-apollo-surface-2 text-apollo-ink rounded px-1.5 py-px text-[11px] font-semibold";

export type PanelLink = { href: string; label: string };
type PanelArticle = BibliometricsStagePaper & { nihCitations?: number | null };

/** What one count opens. `key` names the count, so the open one is marked. */
export type PanelSpec = { key: string; title: string; note: string } & (
  | {
      kind: "articles";
      papers: PanelArticle[];
      /** Show each paper's NIH iCite citations (the h-index lists). */
      citations?: boolean;
      /** A Downstream reach row: each article carries a "Cited by" line. */
      citedBy?: ImpactKey;
      /** The list's own order; "cited" for the h-index lists. */
      sort?: PanelSort;
      link: PanelLink | null;
    }
  | { kind: "docs"; level: CitingLevel; body?: string; n: number; link: PanelLink | null }
  | {
      kind: "inventions";
      inventions: ScholarInvention[];
      n: number;
      download: string;
      reportHref: string | null;
    }
  | {
      kind: "shared";
      /** Every colleague with shared reach, in report 27's order: the box's rows. */
      rows: ScholarSharedRow[];
      /** The scholar's name, for the rows' "Cites" lines. */
      scholar: string;
      link: PanelLink | null;
    }
  | {
      kind: "items";
      n: number;
      noun: [string, string];
      /** Every row, when the page already holds them … */
      rows?: PortfolioItemRow[];
      /** … else the route that serves them a page at a time (`&page=N`). */
      url?: string;
      link?: PanelLink | null;
    }
);

type Ctx = {
  openKey: string | null;
  open: (spec: PanelSpec, trigger: HTMLElement) => void;
  close: () => void;
};
const PanelContext = React.createContext<Ctx | null>(null);

/** A paper's title: a button opening its publication modal. */
export function PaperTitle({
  pmid,
  title,
  className = "",
}: {
  pmid: string;
  title: string;
  className?: string;
}) {
  const { open } = usePublicationModal();
  return (
    <button
      type="button"
      onClick={() => open(pmid)}
      aria-haspopup="dialog"
      data-testid={`bibliometrics-title-${pmid}`}
      {...pubTitleProps(sanitizePubTitle(title), `${LINK} text-left ${className}`)}
    />
  );
}

/** A count that opens its list in the panel; zero stays plain, muted text. */
export function PanelCount({
  n,
  spec,
  unit,
  display,
  label: ariaLabel,
  testId,
  className = "font-medium",
  children,
  ...rest
}: {
  n: number;
  spec: PanelSpec;
  /** Drawn in place of the label (a swatch and a count); `label` should then name it. */
  children?: React.ReactNode;
  /** A bar segment repeating a count: out of the tab order and hidden from readers. */
  tabIndex?: number;
  "aria-hidden"?: boolean;
  style?: React.CSSProperties;
  /** A word after the number, inside the button: "8 inventions". */
  unit?: string;
  /** Shown in place of the number ("39%" for the reach share); `n` still
   *  decides whether there is anything to open. */
  display?: string;
  /** The button's accessible name, when the text alone does not say what it opens. */
  label?: string;
  testId?: string;
  className?: string;
}) {
  const ctx = React.useContext(PanelContext);
  const label = display ?? `${n.toLocaleString("en-US")}${unit && n > 0 ? ` ${unit}` : ""}`;
  if (n === 0 || !ctx) return <span className="text-apollo-ink-2">{children ?? label}</span>;
  const open = ctx.openKey === spec.key;
  return (
    <button
      type="button"
      data-count-panel-trigger=""
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls={open ? PANEL_ID : undefined}
      aria-label={ariaLabel}
      onClick={(e) => (open ? ctx.close() : ctx.open(spec, e.currentTarget))}
      data-testid={testId}
      {...rest}
      className={`${LINK} rounded-sm tabular-nums ${className} ${open ? "bg-apollo-slate-tint font-semibold underline" : ""}`}
    >
      {children ?? label}
    </button>
  );
}

/** Holds the one open list and draws the panel. `query` carries the tab's
 *  filters to the panel's own requests; `articles` names the scholar's
 *  articles in the "Cites" lines. */
export function CountPanelProvider({
  query,
  articles,
  children,
}: {
  query: string;
  articles: Readonly<Record<string, BibliometricsListPaper>>;
  children: React.ReactNode;
}) {
  const [spec, setSpec] = React.useState<PanelSpec | null>(null);
  const trigger = React.useRef<HTMLElement | null>(null);
  const panel = React.useRef<HTMLElement | null>(null);
  const closeButton = React.useRef<HTMLButtonElement | null>(null);

  const close = React.useCallback(() => {
    setSpec(null);
    // A bar segment is a pointer-only twin of a count (`aria-hidden`): focus stays put.
    if (trigger.current?.getAttribute("aria-hidden") !== "true") trigger.current?.focus();
    trigger.current = null;
  }, []);
  const open = React.useCallback((next: PanelSpec, el: HTMLElement) => {
    trigger.current = el;
    setSpec(next);
  }, []);

  // New filters: the open list counted the old ones.
  React.useEffect(() => {
    setSpec(null);
    trigger.current = null;
  }, [query]);

  const key = spec?.key ?? null;
  React.useEffect(() => {
    if (key) closeButton.current?.focus();
  }, [key]);

  React.useEffect(() => {
    if (!key) return;
    // The publication modal (opened from a title in the panel) is modal: Esc
    // and clicks there are its own.
    const modalOpen = () => document.querySelector('[aria-modal="true"]') !== null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !modalOpen()) close();
    };
    const onDown = (e: Event) => {
      const t = e.target instanceof Element ? e.target : null;
      if (!t || panel.current?.contains(t) || modalOpen()) return;
      // Another count replaces the list (its own click does that); a popover is the page's.
      if (t.closest("[data-count-panel-trigger], [data-radix-popper-content-wrapper]")) return;
      close();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [key, close]);

  const ctx = React.useMemo(() => ({ openKey: key, open, close }), [key, open, close]);
  return (
    <PanelContext.Provider value={ctx}>
      {children}
      {spec && typeof document !== "undefined"
        ? createPortal(
            <>
              {/* The scrim only dims: clicks go through to the page, so another
                  count can be opened; a click elsewhere closes (above). */}
              <div
                aria-hidden
                className="pointer-events-none fixed inset-0 z-50 bg-[rgba(20,18,15,0.18)] print:hidden"
                data-testid="bibliometrics-panel-scrim"
              />
              <aside
                ref={panel}
                id={PANEL_ID}
                role="dialog"
                aria-modal="false"
                aria-labelledby={TITLE_ID}
                data-testid="bibliometrics-panel"
                className="bg-apollo-surface border-apollo-border fixed inset-0 z-50 flex flex-col shadow-[-10px_0_30px_rgba(0,0,0,0.14)] sm:left-auto sm:w-[540px] sm:max-w-full sm:border-l print:hidden"
              >
                <div className="border-apollo-border flex items-start justify-between gap-3 border-b px-5 pt-4 pb-2.5">
                  <div className="min-w-0">
                    <h2 id={TITLE_ID} className="text-[17px] leading-snug font-semibold">
                      {spec.title}
                    </h2>
                    <p className="text-apollo-ink-2 mt-0.5 text-[13px]">{spec.note}</p>
                  </div>
                  <button
                    ref={closeButton}
                    type="button"
                    aria-label="Close list"
                    onClick={close}
                    className="border-apollo-border bg-apollo-surface size-9 shrink-0 rounded-lg border text-lg leading-none"
                  >
                    ×
                  </button>
                </div>
                {/* Keyed: a new count starts with an empty search and its own order. */}
                <PanelBody key={spec.key} spec={spec} query={query} articles={articles} />
              </aside>
            </>,
            document.body,
          )
        : null}
    </PanelContext.Provider>
  );
}

const yearOrder = (dir: 1 | -1) => (a: { year: number | null }, b: { year: number | null }) =>
  a.year === b.year ? 0 : a.year === null ? 1 : b.year === null ? -1 : dir * (a.year - b.year);
const plain = (html: string) => htmlToPlainText(html, Number.POSITIVE_INFINITY);

/** Search, order and page a list the tab already holds. */
function ordered<T extends { title: string; year: number | null }>(
  items: readonly T[],
  q: string,
  sort: PanelSort,
): T[] {
  const needle = q.trim().toLowerCase();
  const kept = needle
    ? items.filter((x) => plain(x.title).toLowerCase().includes(needle))
    : [...items];
  // `Array.prototype.sort` is stable: ties keep the list's own order.
  if (sort === "newest") kept.sort(yearOrder(-1));
  if (sort === "oldest") kept.sort(yearOrder(1));
  if (sort === "title") kept.sort((a, b) => plain(a.title).localeCompare(plain(b.title)));
  return kept;
}

function PanelBody({
  spec,
  query,
  articles,
}: {
  spec: PanelSpec;
  query: string;
  articles: Readonly<Record<string, BibliometricsListPaper>>;
}) {
  const sorts: PanelSort[] =
    spec.kind === "shared"
      ? []
      : spec.kind === "articles" && spec.sort === "cited"
        ? ["cited", "newest", "oldest", "title"]
        : ["newest", "oldest", "title"];
  const [q, setQ] = React.useState("");
  const [sort, setSort] = React.useState<PanelSort>(sorts[0] ?? "newest");
  const tools = (
    <div className="border-apollo-border flex gap-2 border-b px-5 py-3">
      <input
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={spec.kind === "shared" ? "Search names or org units" : "Search titles"}
        aria-label="Search this list"
        className={`${FIELD} min-w-0 flex-1`}
      />
      {sorts.length > 0 ? (
        <select
          aria-label="Sort this list"
          value={sort}
          onChange={(e) => setSort(e.target.value as PanelSort)}
          className={FIELD}
        >
          {sorts.map((s) => (
            <option key={s} value={s}>
              {PANEL_SORT_LABEL[s]}
            </option>
          ))}
        </select>
      ) : null}
    </div>
  );
  if (spec.kind === "items") return <ItemsList spec={spec} />;
  return (
    <>
      {tools}
      {spec.kind === "docs" ? (
        <DocsList spec={spec} query={query} q={q} sort={sort} articles={articles} />
      ) : spec.kind === "articles" ? (
        <ArticlesList spec={spec} query={query} q={q} sort={sort} />
      ) : spec.kind === "inventions" ? (
        <InventionsList spec={spec} q={q} sort={sort} articles={articles} />
      ) : (
        <SharedList spec={spec} q={q} />
      )}
    </>
  );
}

/** The scrolling list, and a "Show more" that loads the next page as it
 *  scrolls into view (or when pressed). */
function Scroller({
  children,
  size,
  more,
  onMore,
  empty,
}: {
  children: React.ReactNode;
  /** Items on screen: watched again after each page, so a list still short of
   *  the bottom keeps loading. */
  size: number;
  more: boolean;
  onMore: () => void;
  empty: string | null;
}) {
  const sentinel = React.useRef<HTMLButtonElement | null>(null);
  const onMoreRef = React.useRef(onMore);
  onMoreRef.current = onMore;
  React.useEffect(() => {
    const el = sentinel.current;
    if (!more || !el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) onMoreRef.current();
    });
    io.observe(el);
    return () => io.disconnect();
  }, [more, size]);
  return (
    <div className="flex-1 overflow-y-auto px-5 py-1" data-testid="bibliometrics-panel-list">
      {empty ? <p className="text-apollo-ink-2 py-4 text-[13px]">{empty}</p> : <ul>{children}</ul>}
      {more ? (
        <button
          ref={sentinel}
          type="button"
          onClick={onMore}
          className={`${LINK} my-3 min-h-9 text-sm font-medium`}
        >
          Show more
        </button>
      ) : null}
    </div>
  );
}

function Footer({ count, children }: { count: string; children?: React.ReactNode }) {
  return (
    <div className="border-apollo-border text-apollo-ink-2 flex flex-wrap items-center justify-between gap-2.5 border-t px-5 py-3 text-[13px]">
      <span data-testid="bibliometrics-panel-count">{count}</span>
      {children}
    </div>
  );
}

const FooterLink = ({ link }: { link: PanelLink | null }) =>
  link ? (
    <a href={link.href} className={`${LINK} font-medium`} data-testid="bibliometrics-panel-link">
      {link.label}
    </a>
  ) : null;

/** "3 of 12 articles" while a search narrows the list, else "12 articles". */
const countText = (shown: number, all: number, noun: readonly [string, string]) =>
  shown === all
    ? plural(all, noun[0], noun[1])
    : `${shown.toLocaleString("en-US")} of ${plural(all, noun[0], noun[1])}`;
const noMatch = (q: string) => `No titles match “${q.trim()}”.`;

const ITEM = "border-apollo-border border-b py-3 text-[13.5px] leading-normal last:border-b-0";

function ArticleLine({ p, citations }: { p: PanelArticle; citations?: boolean }) {
  return (
    <>
      <PaperTitle pmid={p.pmid} title={p.title} />
      <div className="text-apollo-ink-2 text-[13px]">
        {p.journal ? <PubJournal value={p.journal} /> : null}
        {p.journal && p.year ? ", " : ""}
        {p.year ?? ""}
        {" · PMID "}
        {p.pmid}
        <CopyPmid pmid={p.pmid} />
        {citations && p.nihCitations != null
          ? ` · ${plural(p.nihCitations, "citation", "citations")}`
          : null}
      </div>
    </>
  );
}

/** A citing document in report 27's line format (its `NotableLine`): the kind,
 *  the reference, a trial's phase and status, the year, then the title,
 *  linking to the document itself. */
export function DocLine({ line }: { line: BibliometricsDocLine }) {
  const parts = [line.ref, line.facts, line.kind === "Registered trial" ? null : line.year].filter(
    (x): x is string | number => x !== null && x !== "",
  );
  const title = plain(line.title);
  return (
    <span>
      <span className={TAG}>{line.kind}</span>{" "}
      {parts.map((x) => (
        <span key={String(x)} className="text-apollo-ink-2">
          {x} ·{" "}
        </span>
      ))}
      {line.url ? (
        <a href={line.url} target="_blank" rel="noopener noreferrer" className={LINK}>
          {title}
        </a>
      ) : (
        <span>{title}</span>
      )}
    </span>
  );
}

/** "Cites <title>, <title> and 2 more articles": the scholar's articles a
 *  document or invention cites, each opening its publication modal. */
function CitesLine({
  pmids,
  articles,
}: {
  pmids: readonly string[];
  articles: Readonly<Record<string, BibliometricsListPaper>>;
}) {
  const known = pmids.flatMap((pmid) => (articles[pmid] ? [articles[pmid]!] : []));
  if (known.length === 0) return null;
  const named = known.slice(0, CITES_NAMED);
  const more = known.length - named.length;
  return (
    <div className="text-apollo-ink-2 mt-1 text-[12.5px]" data-testid="bibliometrics-panel-cites">
      <span className={TAG}>Cites</span>{" "}
      {named.map((p, i) => (
        <React.Fragment key={p.pmid}>
          {i > 0 ? (i === named.length - 1 && more === 0 ? " and " : "; ") : ""}
          <PaperTitle pmid={p.pmid} title={p.title} />
        </React.Fragment>
      ))}
      {more > 0 ? ` and ${plural(more, "more article", "more articles")}` : ""}
    </div>
  );
}

function ArticlesList({
  spec,
  query,
  q,
  sort,
}: {
  spec: Extract<PanelSpec, { kind: "articles" }>;
  query: string;
  q: string;
  sort: PanelSort;
}) {
  const [shown, setShown] = React.useState(PAGE);
  React.useEffect(() => setShown(PAGE), [q, sort]);
  const list = React.useMemo(() => ordered(spec.papers, q, sort), [spec.papers, q, sort]);
  const page = list.slice(0, shown);
  const notable = useCitedBy(spec.citedBy, query, page);
  return (
    <>
      <Scroller
        size={page.length}
        more={list.length > shown}
        onMore={() => setShown((n) => n + PAGE)}
        empty={list.length === 0 ? noMatch(q) : null}
      >
        {page.map((p) => (
          <li key={p.pmid} className={ITEM}>
            <ArticleLine p={p} citations={spec.citations} />
            {spec.citedBy && notable.get(p.pmid) ? (
              <div
                className="text-apollo-ink-2 mt-1 text-[12.5px]"
                data-testid="bibliometrics-panel-cited-by"
              >
                <span className={TAG}>Cited by</span> <DocLine line={notable.get(p.pmid)!} />
              </div>
            ) : null}
          </li>
        ))}
      </Scroller>
      <Footer count={countText(list.length, spec.papers.length, ["article", "articles"])}>
        <FooterLink link={spec.link} />
      </Footer>
    </>
  );
}

/** The "Cited by" line of each article on screen, asked for a page at a time
 *  (`part=cited`); none for a list outside Downstream reach. */
function useCitedBy(level: ImpactKey | undefined, query: string, page: readonly PanelArticle[]) {
  const [notable, setNotable] = React.useState<ReadonlyMap<string, BibliometricsDocLine | null>>(
    new Map(),
  );
  const asked = React.useRef(new Set<string>());
  const want = level ? page.map((p) => p.pmid).filter((pmid) => !asked.current.has(pmid)) : [];
  const wantKey = want.join(",");
  React.useEffect(() => {
    if (!level || wantKey === "") return;
    const pmids = wantKey.split(",");
    for (const pmid of pmids) asked.current.add(pmid);
    for (let i = 0; i < pmids.length; i += CITED_PMIDS_MAX) {
      const chunk = pmids.slice(i, i + CITED_PMIDS_MAX);
      const part = new URLSearchParams({ part: "cited", level, pmids: chunk.join(",") });
      const settle = (got: Record<string, BibliometricsDocLine>) =>
        setNotable((m) => {
          const next = new Map(m);
          for (const pmid of chunk) next.set(pmid, got[pmid] ?? null);
          return next;
        });
      fetch(`${PATH}?${query}&${part}`)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then((d: { notable?: Record<string, BibliometricsDocLine> }) => settle(d.notable ?? {}))
        // The line is extra: a failure leaves the articles without it.
        .catch(() => settle({}));
    }
  }, [level, query, wantKey]);
  return notable;
}

type DocsState = {
  docs: BibliometricsCitingDoc[];
  total: number;
  failed: boolean;
  loading: boolean;
};

function DocsList({
  spec,
  query,
  q,
  sort,
  articles,
}: {
  spec: Extract<PanelSpec, { kind: "docs" }>;
  query: string;
  q: string;
  sort: PanelSort;
  articles: Readonly<Record<string, BibliometricsListPaper>>;
}) {
  const [state, setState] = React.useState<DocsState>({
    docs: [],
    total: 0,
    failed: false,
    loading: true,
  });
  const [search, setSearch] = React.useState("");
  const ctrl = React.useRef<AbortController | null>(null);
  React.useEffect(() => {
    const t = setTimeout(() => setSearch(q.trim()), q.trim() === "" ? 0 : SEARCH_DELAY_MS);
    return () => clearTimeout(t);
  }, [q]);

  const load = React.useCallback(
    (offset: number) => {
      ctrl.current?.abort();
      const c = new AbortController();
      ctrl.current = c;
      setState((s) => ({ ...s, loading: true, failed: false }));
      const part = new URLSearchParams({
        part: "citing",
        level: spec.level,
        ...(spec.body ? { body: spec.body } : {}),
        ...(offset > 0 ? { offset: String(offset) } : {}),
        ...(sort !== "newest" ? { sort } : {}),
        ...(search ? { q: search } : {}),
      });
      fetch(`${PATH}?${query}&${part}`, { signal: c.signal })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then((d: { docs: BibliometricsCitingDoc[]; total: number }) =>
          setState((s) => ({
            docs: offset > 0 ? [...s.docs, ...d.docs] : d.docs,
            total: d.total,
            failed: false,
            loading: false,
          })),
        )
        .catch((err: unknown) => {
          if (c.signal.aborted) return;
          console.error("[bibliometrics] citing documents load failed", err);
          setState((s) => ({ ...s, failed: true, loading: false }));
        });
    },
    [query, spec.level, spec.body, sort, search],
  );
  React.useEffect(() => {
    load(0);
    return () => ctrl.current?.abort();
  }, [load]);

  const { docs, total, failed, loading } = state;
  const empty = failed
    ? null
    : loading && docs.length === 0
      ? "Loading…"
      : docs.length === 0
        ? search
          ? noMatch(search)
          : "No documents to list."
        : null;
  return (
    <>
      {failed ? (
        <p
          className="text-apollo-ink-2 px-5 py-3 text-[13px]"
          data-testid="bibliometrics-docs-failed"
        >
          We couldn&rsquo;t load these documents just now. Please try again.
        </p>
      ) : null}
      <Scroller
        size={docs.length}
        more={!loading && !failed && docs.length < total}
        onMore={() => load(docs.length)}
        empty={empty}
      >
        {docs.map((d) => (
          <li key={d.id} className={ITEM}>
            <DocLine line={d} />
            <CitesLine pmids={d.pmids} articles={articles} />
          </li>
        ))}
      </Scroller>
      <Footer count={countText(search ? total : spec.n, spec.n, ["document", "documents"])}>
        <FooterLink link={spec.link} />
      </Footer>
    </>
  );
}

function InventionsList({
  spec,
  q,
  sort,
  articles,
}: {
  spec: Extract<PanelSpec, { kind: "inventions" }>;
  q: string;
  sort: PanelSort;
  articles: Readonly<Record<string, BibliometricsListPaper>>;
}) {
  const [shown, setShown] = React.useState(PAGE);
  const list = React.useMemo(() => ordered(spec.inventions, q, sort), [spec.inventions, q, sort]);
  return (
    <>
      <Scroller
        size={Math.min(shown, list.length)}
        more={list.length > shown}
        onMore={() => setShown((n) => n + PAGE)}
        empty={list.length === 0 ? noMatch(q) : null}
      >
        {list.slice(0, shown).map((inv) => (
          <li key={inv.id} className={ITEM}>
            {inv.url ? (
              <a href={inv.url} target="_blank" rel="noopener noreferrer" className={LINK}>
                {inv.title}
              </a>
            ) : (
              <span>{inv.title}</span>
            )}
            <div className="text-apollo-ink-2 text-[13px]">
              {[
                inv.holder,
                inv.year ? `${inv.granted ? "granted" : "published"} ${inv.year}` : null,
                inv.number,
              ]
                .filter(Boolean)
                .join(" · ")}
            </div>
            <CitesLine pmids={inv.pmids} articles={articles} />
          </li>
        ))}
      </Scroller>
      <Footer count={countText(list.length, spec.inventions.length, ["invention", "inventions"])}>
        <span className="flex flex-wrap items-center gap-3">
          <Button asChild variant="outline" size="sm" className="min-h-9">
            <a href={spec.download} download data-testid="bibliometrics-patents-download">
              <Download className="size-4" />
              {PATENTS_DOWNLOAD_LABEL}
            </a>
          </Button>
          {spec.reportHref ? (
            <a
              href={spec.reportHref}
              className={`${LINK} font-medium`}
              data-testid="bibliometrics-patents-report"
            >
              Open the Patent citations report
            </a>
          ) : null}
        </span>
      </Footer>
    </>
  );
}

/** "Title, Title": papers of ours, each opening its publication modal. */
function PaperTitles({ papers }: { papers: readonly ScholarSharedPaper[] }) {
  return (
    <>
      {papers.map((p, i) => (
        <React.Fragment key={p.pmid}>
          {i > 0 ? ", " : ""}
          <PaperTitle pmid={p.pmid} title={p.title} />
        </React.Fragment>
      ))}
    </>
  );
}

/**
 * One colleague with shared reach, in report 27's Shared reach row format
 * (`SharedPairToggles`): the name, linked to their profile, and org unit; the
 * shared count; a chip per counted type and the dashed "also N systematic
 * reviews" chip (not counted), each opening its documents inside the row;
 * the example document. Each document names the papers it cites by each of
 * the two, every title opening its publication modal.
 */
export function SharedRow({ row, scholar, testId }: { row: ScholarSharedRow; scholar: string; testId: string }) {
  const docList = (docs: ScholarSharedDoc[]) => (
    <ul className="m-0 mt-1 flex list-none flex-col gap-1.5 p-0">
      {docs.map((d) => (
        <li key={d.key} className="min-w-0" data-testid={`${testId}-doc`}>
          <DocLine line={d} />
          <div className="mt-0.5 pl-2">
            Cites {scholar}: <PaperTitles papers={d.mine} />; {row.name}: <PaperTitles papers={d.theirs} />
          </div>
        </li>
      ))}
    </ul>
  );
  const docs = (n: number) => `${n.toLocaleString("en-US")} shared ${n === 1 ? "document" : "documents"}`;
  return (
    <SharedPairToggles
      testId={testId}
      who={
        <span className="inline-flex flex-wrap items-baseline gap-x-1.5" data-testid={`${testId}-who`}>
          <ScholarHoverCard cwid={row.cwid}>
            {row.profileHref ? (
              <a
                href={row.profileHref}
                className="text-foreground hover:text-apollo-slate font-semibold hover:underline"
                data-testid={`${testId}-name`}
              >
                {row.name}
              </a>
            ) : (
              <span className="font-semibold" data-testid={`${testId}-name`}>
                {row.name}
              </span>
            )}
          </ScholarHoverCard>
          {row.orgUnit ? <small className="text-apollo-ink-2 text-xs">{row.orgUnit}</small> : null}
        </span>
      }
      shared={row.shared}
      sharedAria={`${docs(row.shared)} with ${row.name}`}
      hot={null}
      chips={row.groups.map((g) => ({
        type: g.type,
        label: g.label,
        aria: `${g.label} shared with ${row.name}`,
        panel: docList(g.docs),
      }))}
      reviews={
        row.reviews
          ? {
              type: row.reviews.type,
              label: row.reviews.label,
              aria: `${row.reviews.label[0]!.toUpperCase()}${row.reviews.label.slice(1)} shared with ${row.name}, not counted`,
              panel: docList(row.reviews.docs),
            }
          : null
      }
      example={row.example ? <DocLine line={row.example} /> : null}
      oneName
    />
  );
}

function SharedList({ spec, q }: { spec: Extract<PanelSpec, { kind: "shared" }>; q: string }) {
  const [shown, setShown] = React.useState(PAGE);
  const needle = q.trim().toLowerCase();
  const list = needle
    ? spec.rows.filter(
        (r) => r.name.toLowerCase().includes(needle) || (r.orgUnit ?? "").toLowerCase().includes(needle),
      )
    : spec.rows;
  return (
    <>
      <Scroller
        size={Math.min(shown, list.length)}
        more={list.length > shown}
        onMore={() => setShown((n) => n + PAGE)}
        empty={list.length === 0 ? `No colleagues match “${q.trim()}”.` : null}
      >
        {list.slice(0, shown).map((r) => (
          <li key={r.cwid} className="-mx-4">
            <SharedRow row={r} scholar={spec.scholar} testId="bibliometrics-panel-shared" />
          </li>
        ))}
      </Scroller>
      <Footer count={countText(list.length, spec.rows.length, ["colleague", "colleagues"])}>
        <FooterLink link={spec.link} />
      </Footer>
    </>
  );
}

type ItemsState = { rows: PortfolioItemRow[]; total: number; page: number; done: boolean; failed: boolean; loading: boolean };

/** Report 26's lists: rows handed over whole are paged here; a `url` list
 *  loads `&page=N` from the server as the reader scrolls. */
function ItemsList({ spec }: { spec: Extract<PanelSpec, { kind: "items" }> }) {
  const local = spec.rows;
  const [shown, setShown] = React.useState(PAGE);
  const [state, setState] = React.useState<ItemsState>({ rows: [], total: spec.n, page: 0, done: false, failed: false, loading: !local });
  const ctrl = React.useRef<AbortController | null>(null);
  const load = React.useCallback(
    (page: number) => {
      if (!spec.url) return;
      ctrl.current?.abort();
      const c = new AbortController();
      ctrl.current = c;
      setState((s) => ({ ...s, loading: true, failed: false }));
      fetch(`${spec.url}&page=${page}`, { signal: c.signal })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        // A short page is the last, whatever `total` says (the nightly counts can run ahead of the rows).
        .then((d: { rows: PortfolioItemRow[]; total: number; pageSize: number }) =>
          setState((s) => ({
            rows: page > 1 ? [...s.rows, ...d.rows] : d.rows,
            total: d.total,
            page,
            done: d.rows.length < d.pageSize,
            failed: false,
            loading: false,
          })),
        )
        .catch((err: unknown) => {
          if (c.signal.aborted) return;
          console.error("[translational-portfolio] panel list load failed", err);
          setState((s) => ({ ...s, failed: true, loading: false }));
        });
    },
    [spec.url],
  );
  React.useEffect(() => {
    if (!local) load(1);
    return () => ctrl.current?.abort();
  }, [local, load]);

  const rows = local ? local.slice(0, shown) : state.rows;
  const total = local ? local.length : state.total;
  const more = local ? shown < local.length : !state.loading && !state.failed && !state.done && rows.length < total;
  const onMore = () => (local ? setShown((n) => n + PAGE) : load(state.page + 1));
  return (
    <>
      {state.failed ? (
        <p className="text-apollo-ink-2 px-5 py-3 text-[13px]" data-testid="portfolio-panel-failed">
          We couldn&rsquo;t load this list just now. Please try again.
        </p>
      ) : null}
      <Scroller size={rows.length} more={more} onMore={onMore} empty={state.failed ? null : rows.length === 0 ? (state.loading ? "Loading…" : "Nothing to list.") : null}>
        {rows.map((r) => (
          <li key={`${r.kind}-${r.id}`} className={ITEM} data-testid="portfolio-panel-item">
            <ItemLine row={r} />
          </li>
        ))}
      </Scroller>
      <Footer count={plural(spec.n, spec.noun[0], spec.noun[1])}>{spec.link ? <FooterLink link={spec.link} /> : null}</Footer>
    </>
  );
}

const STAGE_TAG = "bg-apollo-surface-2 text-apollo-ink rounded px-1.5 py-px text-[11px] font-semibold";

function ItemLine({ row }: { row: PortfolioItemRow }) {
  if (row.kind === "paper")
    return (
      <>
        {row.href ? (
          <a href={row.href} target="_blank" rel="noopener noreferrer" {...pubTitleProps(sanitizePubTitle(row.title), `${LINK} text-left`)} />
        ) : (
          <span {...pubTitleProps(sanitizePubTitle(row.title), "text-left")} />
        )}
        <div className="text-apollo-ink-2 flex flex-wrap items-center gap-x-1.5 text-[13px]">
          {row.journal ? <PubJournal value={row.journal} /> : null}
          {row.journal ? <span aria-hidden>·</span> : null}
          <span className="tabular-nums">{row.year}</span>
          <span aria-hidden>·</span>
          <span className={STAGE_TAG}>{row.stage ? row.stage.replace("-", "–") : "No stage"}</span>
        </div>
      </>
    );
  return (
    <>
      {row.kind === "trial" && row.href ? (
        <a href={row.href} target="_blank" rel="noopener noreferrer" className={`${LINK} font-medium`}>
          {row.title}
        </a>
      ) : (
        <span className="font-medium">{row.title}</span>
      )}
      <div className="text-apollo-ink-2 flex flex-wrap items-center gap-x-1.5 text-[13px]">
        <span>{row.meta}</span>
        {/* A grant's stage once it has one (spec L): never a "No stage" on every award while staging is pending. */}
        {row.kind === "grant" && row.stage ? <span className={STAGE_TAG}>{row.stage.replace("-", "–")}</span> : null}
      </div>
      {row.people ? <div className="text-[13px]">{row.people}</div> : null}
    </>
  );
}
