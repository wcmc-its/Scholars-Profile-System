"use client";

/**
 * The signed-in funding list (`/edit/funding`). The whole set arrives with the page, so search,
 * filters, sorting and paging all run here. Mockup approved 2026-12-24.
 */
import { useEffect, useMemo, useRef, useState } from "react";

import { FacetGroup, stripSponsorPrefix } from "@/components/edit/opportunity-browse";
import { sendFundingEvent } from "@/lib/funding/events";
import type { FundingListItem } from "@/lib/funding/list";
import { formatDue, formatUsd } from "@/lib/match-display";

const PAGE_SIZE = 20;
const SYNOPSIS_SHOWN = 700;

const LINK =
  "text-[var(--color-accent-slate)] hover:underline disabled:pointer-events-none disabled:opacity-40";
const CONTROL =
  "border-apollo-border-strong bg-apollo-surface h-9 rounded-md border text-sm focus:border-[var(--color-accent-slate)] focus:outline-none focus:ring-1 focus:ring-[var(--color-accent-slate)]";
const CHIP = "rounded-md border px-1.5 py-px text-xs";

const DUE_LABEL: Record<string, string> = {
  "letter of intent": "Letter of intent due",
  "pre-proposal": "Pre-proposal due",
  application: "Application due",
  nomination: "Nomination due",
  closing: "Listing closes",
};

const daysUntil = (due: string, today: string) =>
  Math.round((Date.parse(due) - Date.parse(today)) / 86_400_000);

function deadlineValues(g: FundingListItem, today: string): string[] {
  if (!g.due) return [g.status === "continuous" ? "Open all year" : "No date given"];
  const n = daysUntil(g.due, today);
  return n <= 30 ? ["Next 30 days", "Next 90 days"] : n <= 90 ? ["Next 90 days"] : ["Later"];
}

/** The filter groups. `order` fixes the option order; without it, most frequent first. */
const GROUPS: ReadonlyArray<{
  title: string;
  values: (g: FundingListItem, today: string) => string[];
  order?: readonly string[];
}> = [
  {
    title: "Deadline",
    values: deadlineValues,
    order: ["Next 30 days", "Next 90 days", "Later", "Open all year", "No date given"],
  },
  {
    title: "Funder type",
    values: (g) => [g.federal ? "Federal" : "Foundations, societies"],
  },
  {
    title: "Who can apply",
    values: (g) => (g.who.length > 0 ? g.who : ["Not stated"]),
    order: ["Faculty", "Postdocs", "Fellows and residents", "Students", "Not stated"],
  },
  { title: "Kind", values: (g) => [g.prize ? "Prizes and awards" : "Grants"] },
  { title: "Limits", values: (g) => (g.limited ? ["Limited submission"] : []) },
  { title: "Research area", values: (g) => (g.area ? [g.area] : []) },
  { title: "Sponsor", values: (g) => [g.sponsor] },
];

type Selected = Readonly<Record<string, ReadonlySet<string>>>;
const DEFAULT_SELECTED: Selected = { Kind: new Set(["Grants"]) };

type Sort = "due" | "new" | "amount";
const SORTS: Record<Sort, (a: FundingListItem, b: FundingListItem) => number> = {
  due: (a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999"),
  new: (a, b) => (b.added ?? "").localeCompare(a.added ?? ""),
  amount: (a, b) => (b.amount ?? 0) - (a.amount ?? 0),
};

export function FundingList({ items, today }: { items: FundingListItem[]; today: string }) {
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<Sort>("due");
  const [selected, setSelected] = useState<Selected>(DEFAULT_SELECTED);
  const [outside, setOutside] = useState(false);
  const [page, setPage] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const [railOpen, setRailOpen] = useState(false);
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => sendFundingEvent("view"), []);

  const rows = useMemo(
    () =>
      items.map((g) => ({
        g,
        text: `${g.title} ${g.sponsor} ${g.synopsis}`.toLowerCase(),
        values: Object.fromEntries(GROUPS.map((x) => [x.title, x.values(g, today)])),
      })),
    [items, today],
  );

  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  // `skip` leaves out one group's own choices, for that group's counts.
  const passes = (r: (typeof rows)[number], skip?: string) =>
    words.every((w) => r.text.includes(w)) &&
    GROUPS.every(({ title }) => {
      const chosen = selected[title];
      return title === skip || !chosen?.size || r.values[title].some((v) => chosen.has(v));
    });

  const pool = outside ? rows : rows.filter((r) => !r.g.outsideMedicine);
  const shown = pool
    .filter((r) => passes(r))
    .map((r) => r.g)
    .sort((a, b) => SORTS[sort](a, b) || a.title.localeCompare(b.title));
  const outsideCount = rows.filter((r) => r.g.outsideMedicine && passes(r)).length;

  function options(title: string, order?: readonly string[]): Array<[string, number]> {
    const counts = new Map<string, number>([...(selected[title] ?? [])].map((v) => [v, 0]));
    for (const r of pool) {
      if (passes(r, title))
        for (const v of r.values[title]) counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    return [...counts].sort((a, b) =>
      order ? order.indexOf(a[0]) - order.indexOf(b[0]) : b[1] - a[1] || a[0].localeCompare(b[0]),
    );
  }

  function toggle(title: string, value: string) {
    const next = new Set(selected[title]);
    if (!next.delete(value)) next.add(value);
    setSelected({ ...selected, [title]: next });
    setPage(0);
  }

  function reset() {
    setSelected(DEFAULT_SELECTED);
    setOutside(false);
    setPage(0);
  }

  const pages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  function goTo(next: number) {
    setPage(next);
    top.current?.scrollIntoView?.();
  }

  return (
    <div ref={top}>
      <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2">
        <input
          type="search"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(0);
          }}
          placeholder="Search title, sponsor or description"
          aria-label="Search grants"
          autoComplete="off"
          className={`${CONTROL} w-[340px] max-w-full px-3`}
        />
        <label className="text-muted-foreground flex items-center gap-2 text-xs">
          Sort
          <select
            value={sort}
            onChange={(e) => {
              setSort(e.target.value as Sort);
              setPage(0);
            }}
            className={`${CONTROL} text-foreground px-2`}
          >
            <option value="due">Deadline (soonest)</option>
            <option value="new">Recently added</option>
            <option value="amount">Largest amount</option>
          </select>
        </label>
        <button
          type="button"
          aria-expanded={railOpen}
          aria-controls="funding-filters"
          onClick={() => setRailOpen(!railOpen)}
          className={`${CONTROL} px-3 lg:hidden`}
        >
          Filters
        </button>
      </div>

      <div className="flex flex-col gap-5 lg:flex-row lg:items-start">
        <aside
          id="funding-filters"
          aria-label="Filter grants"
          className={`bg-apollo-rail border-apollo-rail-border w-full shrink-0 space-y-5 rounded-[var(--apollo-radius-card)] border p-4 lg:block lg:w-[250px] ${railOpen ? "" : "hidden"}`}
        >
          {GROUPS.map(({ title, order }) => (
            <FacetGroup
              key={title}
              title={title}
              options={options(title, order)}
              selected={selected[title] ?? new Set()}
              onToggle={(v) => toggle(title, v)}
            />
          ))}
          {outside || outsideCount > 0 ? (
            <label
              className="flex items-start gap-2 text-sm"
              title="Federal grants in other fields, such as engineering, defense and earth science."
            >
              <input
                type="checkbox"
                checked={outside}
                onChange={(e) => {
                  setOutside(e.target.checked);
                  setPage(0);
                }}
                className="mt-0.5 size-4 shrink-0 accent-[var(--color-accent-slate)]"
              />
              <span className="min-w-0 flex-1">Include outside medicine</span>
              <span className="text-muted-foreground bg-muted flex-none rounded-full px-1.5 py-0.5 text-xs tabular-nums">
                {outsideCount}
              </span>
            </label>
          ) : null}
          <button type="button" onClick={reset} className={`${LINK} text-xs`}>
            Reset filters
          </button>
        </aside>

        <section aria-label="Results" className="min-w-0 flex-1">
          <p className="text-muted-foreground mb-2 text-xs" aria-live="polite">
            {shown.length.toLocaleString("en-US")}{" "}
            {shown.length === 1 ? "opportunity" : "opportunities"}
          </p>
          {shown.length === 0 ? (
            <p className="text-muted-foreground py-8 text-sm">
              Nothing matches. Remove a filter or change the search.
            </p>
          ) : (
            <ul aria-label="Grants" className="flex flex-col gap-2.5">
              {shown.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE).map((g) => (
                <FundingCard
                  key={g.id}
                  g={g}
                  today={today}
                  open={openId === g.id}
                  onToggle={() => {
                    if (openId !== g.id) sendFundingEvent("open", g.id);
                    setOpenId(openId === g.id ? null : g.id);
                  }}
                />
              ))}
            </ul>
          )}
          {pages > 1 ? (
            <div className="text-muted-foreground mt-3.5 flex items-center justify-between text-xs">
              <span>
                Page {current + 1} of {pages}
              </span>
              <span className="flex gap-3">
                <button
                  type="button"
                  className={LINK}
                  disabled={current === 0}
                  onClick={() => goTo(current - 1)}
                >
                  Previous
                </button>
                <button
                  type="button"
                  className={LINK}
                  disabled={current >= pages - 1}
                  onClick={() => goTo(current + 1)}
                >
                  Next
                </button>
              </span>
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}

function Deadline({ g, today }: { g: FundingListItem; today: string }) {
  if (!g.due) {
    return g.status === "continuous" ? (
      <b className="block text-[15px]">Open all year</b>
    ) : (
      <>
        <b className="block text-[15px]">No date given</b>
        <small className="text-muted-foreground block text-xs">see the funder&rsquo;s page</small>
      </>
    );
  }
  const n = daysUntil(g.due, today);
  const kind = DUE_LABEL[g.dueKind ?? ""] ?? (g.status === "forecasted" ? "Expected" : "Due");
  return (
    <>
      <small className="text-muted-foreground block text-xs">{kind}</small>
      <b className={`block text-[15px] tabular-nums ${n <= 30 ? "text-apollo-maroon" : ""}`}>
        {formatDue(g.due)}
      </b>
      <small className="text-muted-foreground block text-xs">
        {n <= 0 ? "today" : n === 1 ? "tomorrow" : `in ${n} days`}
      </small>
    </>
  );
}

function FundingCard({
  g,
  today,
  open,
  onToggle,
}: {
  g: FundingListItem;
  today: string;
  open: boolean;
  onToggle: () => void;
}) {
  const facts = [g.amount ? `Up to ${formatUsd(g.amount)}` : null, ...g.who, g.area].filter(
    Boolean,
  );
  const notes = [
    g.limited ? "Limited submission" : null,
    // On the closed card: it comes before the funder's date, which is the one shown large.
    g.wcmDeadline ? `Internal deadline ${formatDue(g.wcmDeadline)}` : null,
    g.status === "forecasted" ? "Not open yet" : null,
  ].filter(Boolean);
  const wcm = [
    g.wcmLimit,
    g.wcmDeadline ? `internal deadline ${formatDue(g.wcmDeadline)}` : null,
  ].filter(Boolean);
  const detailsId = `funding-${g.id}`;
  return (
    <li className="border-apollo-border bg-apollo-surface grid gap-x-5 gap-y-2 rounded-[var(--apollo-radius-card)] border px-4 py-3.5 shadow-[var(--apollo-shadow-card)] sm:grid-cols-[minmax(0,1fr)_172px]">
      <div className="min-w-0">
        <h2>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? detailsId : undefined}
            onClick={onToggle}
            className="text-left text-[15px] leading-snug font-semibold [overflow-wrap:anywhere] text-[var(--color-accent-slate)] hover:underline"
          >
            {stripSponsorPrefix(g.title, g.sponsor)}
          </button>
        </h2>
        <p className="text-muted-foreground mt-0.5 text-[13px]">{g.sponsor}</p>
        {facts.length + notes.length > 0 ? (
          <p className="mt-2 flex flex-wrap gap-1.5">
            {facts.map((f) => (
              <span key={f} className={`${CHIP} border-apollo-border-strong text-muted-foreground`}>
                {f}
              </span>
            ))}
            {notes.map((f) => (
              <span
                key={f}
                className={`${CHIP} border-apollo-amber-tint-border bg-apollo-amber-tint text-apollo-amber`}
              >
                {f}
              </span>
            ))}
          </p>
        ) : null}
      </div>
      <div className="text-[13px] sm:text-right">
        <Deadline g={g} today={today} />
      </div>
      {open ? (
        <div
          id={detailsId}
          className="border-apollo-border space-y-3 border-t pt-3 text-sm [overflow-wrap:anywhere] sm:col-span-2"
        >
          {wcm.length > 0 ? (
            <p className="border-apollo-slate-tint-border bg-apollo-slate-tint max-w-[75ch] rounded-lg border px-3 py-2">
              <b>Weill Cornell:</b> {wcm.join("; ")}
            </p>
          ) : null}
          <div className="max-w-[75ch]">
            <h3 className="text-muted-foreground text-xs font-semibold">About</h3>
            <p>
              {g.synopsis.length > SYNOPSIS_SHOWN
                ? `${g.synopsis.slice(0, SYNOPSIS_SHOWN).trimEnd()} …`
                : g.synopsis}
            </p>
          </div>
          <div className="max-w-[75ch]">
            <h3 className="text-muted-foreground text-xs font-semibold">Who can apply</h3>
            <p>{g.eligibility || "Not stated. See the funder’s guidelines."}</p>
          </div>
          <p className="flex flex-wrap items-center gap-x-3 gap-y-2">
            {g.url ? (
              <a
                href={g.url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => sendFundingEvent("funder", g.id)}
                // A middle click opens the page too, and fires no `click`.
                onAuxClick={(e) => e.button === 1 && sendFundingEvent("funder", g.id)}
                className="rounded-md bg-[var(--color-accent-slate)] px-3 py-1.5 text-[13px] text-white hover:opacity-90"
              >
                Open the funder&rsquo;s page
              </a>
            ) : null}
            <span className="text-muted-foreground text-xs">
              {g.confirmed
                ? `Last confirmed ${formatDue(g.confirmed)}`
                : `Added ${formatDue(g.added) ?? "earlier"}, not rechecked since`}
            </span>
          </p>
        </div>
      ) : null}
    </li>
  );
}
