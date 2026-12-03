"use client";

/**
 * Report 27's client half: a Publications row's title, which opens the
 * publication modal (`components/publication/publication-modal.tsx`, the one
 * the public pages use); its author list and its count chips (spec F3); a
 * People row's "Papers cited by" chips (spec G2, the `person-papers` route); the
 * header's scope line (spec F2); and the rail's checkbox groups that can
 * never be left empty. The body mounts `PublicationModalProvider` around the
 * list. Nothing here reaches `@/lib/db`: a row's citing documents come from
 * the `paper-docs` route, which runs the report's own access checks.
 */
import Link from "next/link";
import { useEffect, useId, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { X } from "lucide-react";

import { CopyPmid } from "@/components/edit/reports/policy-citations-client";
import { ScholarHoverCard, type ScholarCardFooter } from "@/components/edit/scholar-hover-card";
import { pubTitleProps } from "@/components/publication/pub-html";
import { usePublicationModal } from "@/components/publication/publication-modal";
// Types only: the report module is server code (`@/lib/db`).
import type { ReachPaperDocsGroup, ReachPersonPapers, ReachType } from "@/lib/edit/downstream-reach-report";
import { cn, sanitizePubTitle } from "@/lib/utils";

/** A People row's name (spec G2): the scholar hover card on every name, and,
 *  when the viewer may open it, a link to the bibliometrics report. Radix's
 *  trigger cancels a link's click on iOS, so the touch re-issues it (#2588,
 *  `components/edit/matcha-tab.tsx`). */
export function ReachPersonName({
  cwid,
  name,
  href,
  footer,
  testId,
}: {
  cwid: string;
  name: string;
  href: string | null;
  footer?: ScholarCardFooter;
  testId: string;
}) {
  return (
    <ScholarHoverCard cwid={cwid} footer={footer}>
      {href ? (
        <Link
          href={href}
          prefetch={false}
          onTouchEnd={(e) => {
            e.preventDefault();
            e.currentTarget.click();
          }}
          className="hover:underline"
          title="Full bibliometrics report"
          data-testid={testId}
        >
          {name}
        </Link>
      ) : (
        <span data-testid={testId}>{name}</span>
      )}
    </ScholarHoverCard>
  );
}

/** The paper's title, as the search and profile rows have it: a button that
 *  opens the publication modal. */
export function PaperTitle({ pmid, title }: { pmid: string; title: string }) {
  const { open } = usePublicationModal();
  return (
    <button
      type="button"
      onClick={() => open(pmid)}
      aria-haspopup="dialog"
      data-testid="downstream-reach-title"
      {...pubTitleProps(sanitizePubTitle(title), "text-left font-medium hover:underline")}
    />
  );
}

const LINK = "text-apollo-slate hover:underline";

/**
 * The scope line (spec F2; report header standard, 2026-12-02): every active
 * filter as a pill, in a wrapping row at the top of the body, above the
 * headline numbers. Never in the header: that holds the report's static
 * definition. Clamped to two rows of pills; "Show all filters" appears only
 * when the row overflows, and expands it. Each item's full values are its
 * `title`. The " · " between pills is for a screen reader and a copy, where
 * the pills would otherwise run together.
 */
export function ScopeLine({
  items,
  testId,
}: {
  /** `removeHref`: a filter the rail has no control for, removed by this link. */
  items: { text: string; title: string; removeHref?: string }[];
  testId: string;
}) {
  const ref = useRef<HTMLUListElement>(null);
  const [full, setFull] = useState(false);
  const [over, setOver] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || full) return;
    const measure = () => setOver(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [full, items]);
  return (
    <div data-testid={testId}>
      {items.length === 0 ? (
        <p className="text-muted-foreground m-0 text-[13px]" data-not-a-count>
          No filters set
        </p>
      ) : (
        <ul
          ref={ref}
          // Two rows of pills (25.5px each) and the gap between them.
          className={cn("m-0 flex list-none flex-wrap gap-2 p-0", !full && "max-h-[60px] overflow-hidden")}
          data-not-a-count
        >
          {items.map((i, n) => (
            <li
              key={n}
              title={i.title}
              className="bg-apollo-surface-2 border-apollo-border-strong inline-flex items-center gap-1.5 max-w-full rounded-full border px-2.5 py-0.5 text-[13px] leading-normal"
            >
              {n > 0 && <span className="sr-only"> · </span>}
              <span className="truncate first-letter:uppercase">{i.text}</span>
              {i.removeHref && (
                <a
                  href={i.removeHref}
                  aria-label={`Remove ${i.text}`}
                  className="text-muted-foreground hover:text-foreground -mr-1 inline-grid size-4 place-items-center rounded-full"
                >
                  <X size={12} aria-hidden />
                </a>
              )}
            </li>
          ))}
        </ul>
      )}
      {(over || full) && (
        <button type="button" className={cn(LINK, "mt-1 text-[13px]")} aria-expanded={full} onClick={() => setFull(!full)}>
          {full ? "Show less" : "Show all filters"}
        </button>
      )}
    </div>
  );
}

/** A row's authors as text (spec F3): up to three, then "+N", a button that
 *  shows the rest in place. Each name's full form is its `title`. */
export function AuthorList({ authors }: { authors: { short: string; full: string }[] }) {
  const [open, setOpen] = useState(false);
  const shown = open ? authors : authors.slice(0, 3);
  const rest = authors.length - 3;
  return (
    <span data-testid="downstream-reach-authors">
      {shown.map((a, i) => (
        <span key={i} title={a.full}>
          {i > 0 && ", "}
          {a.short}
        </span>
      ))}
      {rest > 0 && (
        <>
          {" "}
          <button
            type="button"
            className={LINK}
            aria-expanded={open}
            aria-label={open ? "Show fewer authors" : `${rest} more ${rest === 1 ? "author" : "authors"}`}
            onClick={() => setOpen(!open)}
            data-testid="downstream-reach-authors-more"
          >
            {open ? "less" : `+${rest}`}
          </button>
        </>
      )}
    </span>
  );
}

/** A row's research areas as links: up to two, then "+N", a button that shows
 *  the rest in place (as `AuthorList`'s does). */
export function AreaList({ areas }: { areas: { id: string; label: string; href: string; picked: boolean }[] }) {
  const [open, setOpen] = useState(false);
  const shown = open ? areas : areas.slice(0, 2);
  const rest = areas.length - 2;
  return (
    <span data-testid="paper-areas">
      {shown.map((a, i) => (
        <span key={a.id}>
          {i > 0 && " · "}
          <Link href={a.href} aria-label={`${a.label}. Show only this area.`} className={cn(LINK, a.picked && "font-medium")}>
            {a.label}
          </Link>
        </span>
      ))}
      {rest > 0 && (
        <>
          {" "}
          <button
            type="button"
            className={LINK}
            aria-expanded={open}
            aria-label={open ? "Show fewer research areas" : `${rest} more research ${rest === 1 ? "area" : "areas"}`}
            onClick={() => setOpen(!open)}
            data-testid="paper-areas-more"
          >
            {open ? "less" : `+${rest}`}
          </button>
        </>
      )}
    </span>
  );
}

export type RowChip = {
  type: ReachType;
  /** "9 clinical studies". */
  label: string;
  /** The Citing documents view filtered to the paper and the type: the list the chip counts.
   *  Optional: with none, the open list carries no link out. */
  docsHref?: string;
  /** Optional hover text, also added to the open list's heading (a type's breakdown). */
  title?: string;
};

type Loaded = { status: "loading" } | { status: "error" } | { status: "ok"; groups: ReachPaperDocsGroup[] };

/**
 * A Publications row's count chips, its citing-document line and the list
 * they open (spec F3). Each chip is a toggle (`aria-expanded`) that lists the
 * paper's citing documents of its type inside the row; another chip switches
 * the list, the open one closes it. "All N citing documents ›", the chip row's
 * last item (a link-styled toggle, not a chip), lists every type, grouped in
 * the chips' order; it shows only with two or more chips, since with one it
 * is that chip's list (Paul, 2026-11-30). While any list is open the
 * citing-document line hides: it would repeat the list's first entry. Lists
 * are fetched on demand from `endpoint` (the `paper-docs` route under the
 * page's query string), once each.
 */
export function RowCitations({
  chips,
  hot,
  total,
  allHref,
  endpoint,
  notable,
  leading,
  trailing,
}: {
  /** One per ticked type with a count, in the type order. */
  chips: RowChip[];
  /** The cited-by filter's type: its chip is emphasized. */
  hot: ReachType | null;
  /** The row's citing documents of every ticked type. */
  total: number;
  /** The Citing documents view for the paper, every ticked type. Optional:
   *  with none (and no chip's `docsHref`), the open list carries no link out. */
  allHref?: string;
  endpoint: string;
  /** The citing-document line (the row's most notable document), server-drawn. */
  notable: ReactNode;
  /** Optional: drawn at the start of the chips' line (a label for the chips). */
  leading?: ReactNode;
  /** Optional: drawn at the end of the chips' line. */
  trailing?: ReactNode;
}) {
  const panelId = useId();
  const [open, setOpen] = useState<ReachType | "all" | null>(null);
  const [cache, setCache] = useState<Record<string, Loaded>>({});
  const toggle = (key: ReachType | "all") => {
    const next = open === key ? null : key;
    setOpen(next);
    // A failed load is tried again on the next open.
    if (next === null || (cache[next] && cache[next].status !== "error")) return;
    setCache((c) => ({ ...c, [next]: { status: "loading" } }));
    fetch(next === "all" ? endpoint : `${endpoint}&only=${next}`, { headers: { accept: "application/json" } })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j: { groups: ReachPaperDocsGroup[] }) => setCache((c) => ({ ...c, [next]: { status: "ok", groups: j.groups } })))
      .catch(() => setCache((c) => ({ ...c, [next]: { status: "error" } })));
  };
  const loaded = open ? cache[open] : undefined;
  const chipOf = (t: ReachType) => chips.find((c) => c.type === t);
  const outHref = open === "all" ? allHref : (chipOf(open as ReachType)?.docsHref ?? allHref);
  const showAll = chips.length > 1 && total > 1;
  return (
    <>
      {(chips.length > 0 || trailing) && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5" data-testid="downstream-reach-chips-row">
          {chips.length > 0 && leading}
          {chips.map((c) => (
            <button
              key={c.type}
              type="button"
              title={c.title}
              aria-expanded={open === c.type}
              aria-controls={panelId}
              onClick={() => toggle(c.type)}
              data-testid={`downstream-reach-chip-${c.type}`}
              className={cn(
                "min-h-[26px] rounded-full border px-2.5 py-0.5 text-xs whitespace-nowrap tabular-nums",
                c.type === hot
                  ? "bg-apollo-slate border-apollo-slate font-semibold text-white"
                  : open === c.type
                    ? "border-apollo-slate text-apollo-slate bg-background"
                    : "bg-apollo-surface-2 text-muted-foreground hover:border-apollo-slate hover:text-apollo-slate border-transparent",
              )}
            >
              {c.label}
            </button>
          ))}
          {showAll && (
            <button
              type="button"
              className={cn(LINK, "min-h-[26px] px-1 text-xs whitespace-nowrap tabular-nums")}
              aria-expanded={open === "all"}
              aria-controls={panelId}
              onClick={() => toggle("all")}
              data-testid="downstream-reach-show-all-docs"
            >
              {open === "all" ? (
                "Hide list"
              ) : (
                // The chevron is decoration; read aloud it is a stray quotation mark.
                <>
                  All {total.toLocaleString()} citing documents <span aria-hidden="true">›</span>
                </>
              )}
            </button>
          )}
          {trailing}
        </div>
      )}
      {notable && open === null && (
        <div className="mt-2 line-clamp-2 min-w-0 text-[13px]" data-testid="downstream-reach-notable">
          {notable}
        </div>
      )}
      <div id={panelId} aria-live="polite">
        {open && (
          <div className="border-apollo-border text-muted-foreground mt-2.5 border-l-[3px] py-1 pl-3 text-[13px]" data-testid="downstream-reach-row-docs">
            {!loaded || loaded.status === "loading" ? (
              <p className="m-0">Loading citing documents…</p>
            ) : loaded.status === "error" ? (
              <p className="m-0">
                The citing documents did not load.
                {outHref && (
                  <>
                    {" "}
                    <a href={outHref} className={LINK}>
                      Open them in Citing documents
                    </a>
                  </>
                )}
              </p>
            ) : (
              <>
                {loaded.groups.map((g) => {
                  const chip = chipOf(g.type);
                  const groupHref = chip?.docsHref ?? allHref;
                  const heading = `${chip?.label ?? g.type}${chip?.title ? ` (${chip.title})` : ""}`;
                  return (
                    <div key={g.type} className="mb-2">
                      {groupHref ? (
                        <a href={groupHref} className="text-foreground font-semibold hover:underline">
                          {heading}
                        </a>
                      ) : (
                        <span className="text-foreground font-semibold">{heading}</span>
                      )}
                      <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0">
                        {g.docs.map((d, i) => (
                          <li key={i} className="min-w-0">
                            <span className="bg-apollo-surface-2 text-foreground mr-1.5 rounded px-1.5 py-px text-[11.5px] font-medium">
                              {d.kind}
                            </span>
                            <span data-not-a-count>
                              {[d.source, d.facts, d.year].filter((x) => x !== null && x !== "").join(" · ")}
                              {(d.source || d.facts || d.year !== null) && " · "}
                            </span>
                            {d.url.startsWith("https://") ? (
                              <a href={d.url} target="_blank" rel="noopener noreferrer" className={LINK}>
                                {d.title}
                              </a>
                            ) : (
                              d.title
                            )}
                          </li>
                        ))}
                      </ul>
                      {g.total > g.docs.length && (
                        <p className="m-0 mt-1">
                          The first <span data-not-a-count>{g.docs.length.toLocaleString()}</span> of{" "}
                          {groupHref ? (
                            <a href={groupHref} className={LINK}>
                              {g.total.toLocaleString()}
                            </a>
                          ) : (
                            g.total.toLocaleString()
                          )}
                        </p>
                      )}
                    </div>
                  );
                })}
                {outHref && (
                  <a href={outHref} className={LINK}>
                    Open in Citing documents
                  </a>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </>
  );
}

/**
 * A rail checkbox group with an "All" box on top (spec E2): every option the
 * filter includes is shown ticked, so no state reads "none = everything".
 * Unticking the last option (or "All" while everything is ticked) is refused
 * with "Choose at least one."; its `change` never reaches the auto-submitting
 * form. Inputs stay uncontrolled: "All" ticks the boxes
 * in the DOM before its `change` bubbles, so the form submits them. Without
 * JS a group can still be emptied; the parser reads that as every option.
 * The rail's Citing type uses it; Person type and Stage are report 9's
 * `RailChecklist` instead, where none checked means all.
 */
export function AtLeastOneChecklist({
  name,
  options,
  selected,
  testId,
}: {
  name: string;
  options: ReadonlyArray<{ value: string; label: string }>;
  /** What the filter includes now; every option when it is unfiltered. */
  selected: ReadonlyArray<string>;
  testId?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const all = useRef<HTMLInputElement>(null);
  const [refused, setRefused] = useState(false);
  const boxes = () => [...root.current!.querySelectorAll<HTMLInputElement>(`input[name="${name}"]:not([data-all])`)];
  // React derives a checkbox's `change` from its click, so cancelling the click
  // would not stop the form's `onChange`: refuse in `change`, stop it there,
  // and put the tick back by hand.
  const refuse = (e: ChangeEvent<HTMLInputElement>) => {
    e.stopPropagation();
    e.currentTarget.checked = true;
    setRefused(true);
  };
  const onAll = (e: ChangeEvent<HTMLInputElement>) => {
    if (!e.currentTarget.checked) return refuse(e);
    for (const b of boxes()) b.checked = true;
  };
  const onOne = (e: ChangeEvent<HTMLInputElement>) => {
    const group = boxes();
    if (group.every((b) => !b.checked)) return refuse(e);
    setRefused(false);
    all.current!.checked = group.every((b) => b.checked);
  };
  const row = "hover:bg-apollo-rail-hover -mx-1.5 flex cursor-pointer items-start gap-2.5 rounded-md px-1.5 py-[5px] text-sm";
  const box = "accent-apollo-maroon mt-0.5 size-4 shrink-0";
  return (
    <div ref={root} className="flex flex-col gap-0.5" data-testid={testId}>
      <label className={row}>
        <input
          ref={all}
          type="checkbox"
          data-all=""
          defaultChecked={options.every((o) => selected.includes(o.value))}
          onChange={onAll}
          className={box}
        />
        <span className="leading-[1.35] font-medium">All</span>
      </label>
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {options.map((o) => (
          <li key={o.value}>
            <label className={row}>
              <input
                type="checkbox"
                name={name}
                value={o.value}
                defaultChecked={selected.includes(o.value)}
                onChange={onOne}
                className={box}
              />
              <span className="min-w-0 flex-1 leading-[1.35]">{o.label}</span>
            </label>
          </li>
        ))}
      </ul>
      <p role="status" className="text-apollo-maroon text-xs">
        {refused ? "Choose at least one." : ""}
      </p>
    </div>
  );
}

export type PersonChip = {
  type: ReachType;
  /** "Guidelines and policy": the name the row shows. */
  name: string;
  /** "guidelines and policy". */
  label: string;
  /** The person's papers this type cites; zero shows a dash and opens nothing. */
  count: number;
  /** The Publications view with the person and the cited-by filter: the list the chip counts. */
  openHref: string;
  /** The `person-papers` route under the same query string. */
  endpoint: string;
};

type LoadedPapers =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ok"; total: number; papers: ReachPersonPapers["papers"] };

/**
 * A People row's right column and the list under the row (spec G2, shaped
 * as report 26's scholar row): `children` (the reach bar) across the top,
 * then one line of the citing types with the person's papers each cites, a
 * dash for none. Each count is a toggle (`aria-expanded`) that lists the
 * person's papers of its type under the row, fetched on demand from its
 * `endpoint` (the `person-papers` route, the same list as `openHref`), once
 * each; another count switches the list, the open one closes it. The list
 * ends with "Open in Publications", which adds the person and the type as
 * filters. Renders two cells of the row's grid.
 */
export function PersonChips({
  chips,
  hot,
  name,
  children,
}: {
  chips: PersonChip[];
  hot: ReachType | null;
  name: string;
  children?: ReactNode;
}) {
  const panelId = useId();
  const [open, setOpen] = useState<ReachType | null>(null);
  const [cache, setCache] = useState<Partial<Record<ReachType, LoadedPapers>>>({});
  const toggle = (c: PersonChip) => {
    const next = open === c.type ? null : c.type;
    setOpen(next);
    // A failed load is tried again on the next open.
    if (next === null || (cache[next] && cache[next].status !== "error")) return;
    setCache((m) => ({ ...m, [next]: { status: "loading" } }));
    fetch(c.endpoint, { headers: { accept: "application/json" } })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j: ReachPersonPapers) => setCache((m) => ({ ...m, [next]: { status: "ok", total: j.total, papers: j.papers } })))
      .catch(() => setCache((m) => ({ ...m, [next]: { status: "error" } })));
  };
  const chip = open ? chips.find((c) => c.type === open) : undefined;
  const loaded = open ? cache[open] : undefined;
  return (
    <>
      <div className="col-span-2 mt-2 flex min-w-0 flex-col gap-1.5 md:col-span-1 md:mt-0 md:pt-1">
        {children}
        <div
          role="group"
          aria-label={`Papers by ${name} cited by`}
          className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs"
          data-testid="downstream-reach-person-chips"
        >
          {chips.map((c) => {
            const label = `${c.count.toLocaleString()} ${c.count === 1 ? "paper" : "papers"} by ${name} cited by ${c.label}`;
            const cell = cn("inline-flex items-center gap-1.5 whitespace-nowrap", c.type === hot && "bg-apollo-slate rounded-[3px] px-1.5 text-white");
            const text = <span className={c.type === hot ? "text-white" : "text-muted-foreground"}>{c.name}</span>;
            return c.count > 0 ? (
              <button
                key={c.type}
                type="button"
                aria-expanded={open === c.type}
                aria-controls={panelId}
                aria-label={label}
                title={label}
                onClick={() => toggle(c)}
                data-testid={`downstream-reach-person-chip-${c.type}`}
                className={cn(cell, "group cursor-pointer", open === c.type && c.type !== hot && "underline")}
              >
                {text}
                <span className={cn("font-semibold tabular-nums group-hover:underline", c.type === hot ? "text-white" : "text-foreground")}>
                  {c.count.toLocaleString()}
                </span>
              </button>
            ) : (
              <span key={c.type} className={cell} data-testid={`downstream-reach-person-chip-${c.type}`}>
                {text}
                <span aria-hidden className="text-[#6f6a5e]">
                  –
                </span>
                <span className="sr-only">0</span>
              </span>
            );
          })}
        </div>
      </div>
      <div id={panelId} aria-live="polite" className="col-span-full min-w-0">
        {chip && (
          <div className="border-apollo-border text-muted-foreground mt-2.5 border-l-[3px] py-1 pl-3 text-[13px] md:ml-[52px]" data-testid="downstream-reach-person-papers">
            {!loaded || loaded.status === "loading" ? (
              <p className="m-0">Loading papers…</p>
            ) : loaded.status === "error" ? (
              <p className="m-0">
                The papers did not load.{" "}
                <a href={chip.openHref} className={LINK}>
                  Open them in Publications
                </a>
              </p>
            ) : (
              <>
                <p className="text-foreground m-0 font-semibold">
                  <a href={chip.openHref} className="hover:underline">
                    {loaded.total.toLocaleString()} {loaded.total === 1 ? "paper" : "papers"}
                  </a>{" "}
                  cited by {chip.label}
                </p>
                <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0">
                  {loaded.papers.map((r) => (
                    <li key={r.pmid} className="min-w-0">
                      <span className="text-foreground" data-not-a-count>
                        {r.title}
                      </span>
                      <span data-not-a-count>
                        {r.year !== null && ` · ${r.year}`} ·{" "}
                        <a
                          href={`https://pubmed.ncbi.nlm.nih.gov/${r.pmid}/`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={cn(LINK, "whitespace-nowrap")}
                        >
                          PMID {r.pmid}
                        </a>
                        {/* The copy button, as on the Publications rows (`PubMeta`'s `copy`). */}
                        <CopyPmid pmid={r.pmid} />
                      </span>
                    </li>
                  ))}
                </ul>
                {loaded.total > loaded.papers.length && (
                  <p className="m-0 mt-1">
                    The first <span data-not-a-count>{loaded.papers.length.toLocaleString()}</span> of{" "}
                    <a href={chip.openHref} className={LINK}>
                      {loaded.total.toLocaleString()}
                    </a>
                  </p>
                )}
                <p className="m-0 mt-1.5">
                  <a href={chip.openHref} className={LINK} data-testid="downstream-reach-person-open">
                    Open in Publications
                  </a>{" "}
                  <span>(adds {name} and the {chip.label} filter)</span>
                </p>
              </>
            )}
          </div>
        )}
      </div>
    </>
  );
}
