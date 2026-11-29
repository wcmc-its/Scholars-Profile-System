"use client";

/**
 * Report 27's client half: a Publications row's title, which opens the
 * publication modal (`components/publication/publication-modal.tsx`, the one
 * the public pages use); its author list and its count chips (spec F3); the
 * header's scope line (spec F2); and the rail's checkbox groups that can
 * never be left empty. The body mounts `PublicationModalProvider` around the
 * list. Nothing here reaches `@/lib/db`: a row's citing documents come from
 * the `paper-docs` route, which runs the report's own access checks.
 */
import { useEffect, useId, useRef, useState, type ChangeEvent, type ReactNode } from "react";

import { pubTitleProps } from "@/components/publication/pub-html";
import { usePublicationModal } from "@/components/publication/publication-modal";
// Types only: the report module is server code (`@/lib/db`).
import type { ReachPaperDocsGroup, ReachType } from "@/lib/edit/downstream-reach-report";
import { cn, sanitizePubTitle } from "@/lib/utils";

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
 * The header's scope line (spec F2): every active filter in one line of plain
 * text, clamped to two lines. "Show all filters" appears only when the line
 * overflows, and expands it. Each item's full values are its `title`.
 */
export function ScopeLine({
  items,
  testId,
}: {
  /** `removeHref`: a filter the rail has no control for, removed by this link. */
  items: { text: string; title: string; removeHref?: string }[];
  testId: string;
}) {
  const ref = useRef<HTMLParagraphElement>(null);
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
      <p
        ref={ref}
        className={cn("text-muted-foreground m-0 text-sm", !full && "line-clamp-2")}
        title={items.map((i) => i.title).join("\n")}
        data-not-a-count
      >
        {items.length === 0
          ? "No filters set"
          : items.map((i, n) => (
              <span key={n} title={i.title}>
                {n > 0 && " · "}
                {i.text}
                {i.removeHref && (
                  <a href={i.removeHref} className={cn(LINK, "ml-1")} aria-label={`Remove ${i.text}`}>
                    ×
                  </a>
                )}
              </span>
            ))}
      </p>
      {(over || full) && (
        <button type="button" className={cn(LINK, "text-[13px]")} aria-expanded={full} onClick={() => setFull(!full)}>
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
 * the list, the open one closes it. "Show all N" lists every type, grouped in
 * the chips' order. Lists are fetched on demand from `endpoint` (the
 * `paper-docs` route under the page's query string), once each.
 */
export function RowCitations({
  chips,
  hot,
  total,
  allHref,
  endpoint,
  notable,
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
  /** Optional: drawn at the end of the chips' line. */
  trailing?: ReactNode;
}) {
  const panelId = useId();
  const [open, setOpen] = useState<ReachType | "all" | null>(null);
  const [cache, setCache] = useState<Record<string, Loaded>>({});
  const toggle = (key: ReachType | "all") => {
    const next = open === key ? null : key;
    setOpen(next);
    if (next === null || cache[next]) return;
    setCache((c) => ({ ...c, [next]: { status: "loading" } }));
    fetch(next === "all" ? endpoint : `${endpoint}&only=${next}`, { headers: { accept: "application/json" } })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j: { groups: ReachPaperDocsGroup[] }) => setCache((c) => ({ ...c, [next]: { status: "ok", groups: j.groups } })))
      .catch(() => setCache((c) => ({ ...c, [next]: { status: "error" } })));
  };
  const loaded = open ? cache[open] : undefined;
  const chipOf = (t: ReachType) => chips.find((c) => c.type === t);
  const outHref = open === "all" ? allHref : (chipOf(open as ReachType)?.docsHref ?? allHref);
  return (
    <>
      {(chips.length > 0 || trailing) && (
        <div className="mt-2 flex flex-wrap gap-1.5" data-testid="downstream-reach-chips-row">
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
          {trailing}
        </div>
      )}
      {(notable || total > 1) && (
        <div className="mt-2 flex items-start gap-2 text-[13px]">
          {notable && (
            <div className="line-clamp-2 min-w-0" data-testid="downstream-reach-notable">
              {notable}
            </div>
          )}
          {total > 1 && (
            <button
              type="button"
              className={cn(LINK, "shrink-0 tabular-nums")}
              aria-expanded={open === "all"}
              aria-controls={panelId}
              onClick={() => toggle("all")}
              data-testid="downstream-reach-show-all-docs"
            >
              {open === "all" ? "Hide list" : `Show all ${total.toLocaleString()}`}
            </button>
          )}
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
  const boxes = () => [...root.current!.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)];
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
