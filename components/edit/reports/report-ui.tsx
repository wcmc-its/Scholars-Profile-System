/**
 * The building blocks the redesigned report bodies share (reports redesign,
 * 2026-09-24; mockups `Pub Reports/*.dc.html`): the filter rail, its
 * collapsible sections, the active-filter chips, the headline numbers, and
 * the white results card. Server-safe (no hooks, no client state), so a body
 * can render them directly; the one client helper, {@link useShowMore}, lives
 * in `report-show-more.ts`.
 *
 * A rail section is a native `<details>`: collapsed, its inputs stay in the
 * DOM, so they still ride the body's GET `AutoSubmitForm` — collapsing a
 * section never drops a filter. Nothing here reads a filter; each body passes
 * the labels, summaries and hrefs it computed.
 */
import * as React from "react";
import Link from "next/link";
import { Download, Info, X } from "lucide-react";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Caret } from "@/components/ui/caret";
import { ClickTip, TIP_DOT } from "@/components/ui/click-tip";

/** The rail around a body's filters: "Filters", the reset link, a help line,
 *  then the sections. `resetHref` null → the reset link renders disabled
 *  (nothing to reset). */
export function ReportRail({
  resetHref,
  resetLabel = "Reset to defaults",
  help,
  children,
  className,
  testId = "report-rail",
}: {
  resetHref: string | null;
  resetLabel?: string;
  help?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  testId?: string;
}) {
  return (
    <aside
      className={cn(
        "bg-apollo-rail border-apollo-rail-border rounded-[var(--apollo-radius-card)] border",
        className,
      )}
      data-testid={testId}
    >
      <div className="flex items-center justify-between px-[18px] pt-3.5 pb-2.5">
        <div className="text-[15px] font-semibold">Filters</div>
        {resetHref === null ? (
          <span className="text-muted-foreground/60 text-xs" aria-disabled="true">
            {resetLabel}
          </span>
        ) : (
          <Link href={resetHref} className="text-muted-foreground hover:text-foreground text-xs">
            {resetLabel}
          </Link>
        )}
      </div>
      {help && <div className="text-muted-foreground px-[18px] pb-3 text-[13px]">{help}</div>}
      {children}
    </aside>
  );
}

/** One rail section: an uppercase label, the current value as the summary
 *  line, a 20px chevron; the controls below when open. `wrapSummary` lets
 *  the summary run to two lines before its ellipsis (report 27, Paul,
 *  2026-11-30: "Weill Cornell Medical College in Q…" said too little); off,
 *  it is one line, as on report 9. */
export function RailSection({
  label,
  summary,
  defaultOpen = false,
  wrapSummary = false,
  children,
  testId,
}: {
  label: string;
  summary: React.ReactNode;
  defaultOpen?: boolean;
  wrapSummary?: boolean;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <details className="group border-apollo-rail-border border-t" open={defaultOpen} data-testid={testId}>
      <summary className="hover:bg-apollo-rail-hover flex cursor-pointer list-none items-center gap-2.5 px-[18px] py-3 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1">
          <span className="text-muted-foreground block text-xs font-semibold tracking-[0.08em] uppercase">
            {label}
          </span>
          <span
            className={wrapSummary ? "mt-0.5 line-clamp-2 text-sm" : "mt-0.5 block truncate text-sm"}
            data-testid={wrapSummary && testId ? `${testId}-summary` : undefined}
            // A clamped summary can still lose its tail; the hover title keeps it reachable.
            title={wrapSummary && typeof summary === "string" ? summary : undefined}
          >
            {summary}
          </span>
        </span>
        <Caret dropdown className="text-muted-foreground size-5" />
      </summary>
      <div className="flex flex-col gap-3 px-[18px] pt-0.5 pb-4">{children}</div>
    </details>
  );
}

/** Around the sections of a rail group (`RailToggleSection`: People, Papers):
 *  full bleed on the right, set in from the group's title on the left, so
 *  the sections read as its parts. */
export const RAIL_GROUP_BODY = "-mr-[18px] -mb-4 -ml-1.5";

export type FilterChip = {
  group: string;
  value: string;
  /** The URL without this filter; null → a chip with no remove button
   *  (e.g. the year range, which always has a value). */
  removeHref: string | null;
  /** A CWID shown after the value, in monospace. */
  mono?: string;
};

/** The active filters as removable pills, above the tabs. */
export function FilterChips({ chips, testId = "report-chips" }: { chips: ReadonlyArray<FilterChip>; testId?: string }) {
  if (chips.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-2" data-testid={testId}>
      {chips.map((c) => (
        <li
          key={`${c.group}:${c.value}:${c.mono ?? ""}`}
          // White: it comes off. Grey: it stays (a default that always has a value, the page's own subject).
          className={cn(
            "border-apollo-border-strong inline-flex items-center gap-1.5 rounded-full border py-0.5 pl-2.5 text-[13px]",
            c.removeHref !== null ? "bg-apollo-surface pr-1.5" : "bg-apollo-surface-2 pr-2.5",
          )}
        >
          <span className="text-muted-foreground">{c.group}:</span>
          <span>{c.value}</span>
          {c.mono && <span className="font-mono text-xs">{c.mono}</span>}
          {c.removeHref !== null && (
            <Link
              href={c.removeHref}
              aria-label={`Remove ${c.group}: ${c.value}${c.mono ? ` ${c.mono}` : ""}`}
              className="text-muted-foreground hover:text-foreground inline-grid size-4 place-items-center rounded-full"
            >
              <X size={12} aria-hidden />
            </Link>
          )}
        </li>
      ))}
    </ul>
  );
}

/** The headline numbers (e.g. "69 scholars · 86 distinct publications"),
 *  with the download button and its note at the right (`aside`). */
export function ReportStats({
  stats,
  aside,
  testId = "report-stats",
}: {
  stats: ReadonlyArray<{ value: React.ReactNode; label: string }>;
  aside?: React.ReactNode;
  testId?: string;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-6" data-testid={testId}>
      <dl className="flex flex-wrap gap-x-10 gap-y-4">
        {stats.map((s) => (
          <div key={s.label} className="flex flex-col-reverse">
            <dt className="font-medium first-letter:uppercase">{s.label}</dt>
            <dd className="text-[30px] leading-[1.2] font-semibold tracking-[-0.025em] tabular-nums">{s.value}</dd>
          </div>
        ))}
      </dl>
      {aside && <div className="max-w-[340px] min-w-0">{aside}</div>}
    </div>
  );
}

/** The white card the results sit in, beside the rail. */
export function ReportCard({ children, className, ...rest }: React.ComponentProps<"section">) {
  return (
    <section
      {...rest}
      className={cn(
        "bg-apollo-surface border-apollo-border min-w-0 rounded-[var(--apollo-radius-card)] border p-6 sm:p-8",
        className,
      )}
    >
      {children}
    </section>
  );
}

/** Rail + results: a 290px rail beside the card on large screens; stacked
 *  (the body puts its rail in `FiltersSheet` for phones) below `lg`. The rail
 *  sticks below the console bar (h-14) and scrolls inside itself, so a rail
 *  taller than the window is reachable to its end. `railScrollsWithPage`
 *  (report 27, Paul, 2026-11-30): the rail is not pinned and has no scroll
 *  area of its own, so every section is reached by scrolling the page. */
export function ReportLayout({
  rail,
  railScrollsWithPage = false,
  children,
}: {
  rail: React.ReactNode;
  railScrollsWithPage?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="mt-7 grid items-start gap-6 lg:grid-cols-[290px_minmax(0,1fr)]">
      <div
        className={
          railScrollsWithPage
            ? "hidden lg:block"
            : "hidden lg:sticky lg:top-[4.5rem] lg:block lg:max-h-[calc(100vh-5.5rem)] lg:overflow-y-auto"
        }
        data-testid="report-layout-rail"
      >
        {rail}
      </div>
      {children}
    </div>
  );
}

/** The header's download (`ReportRender.aside`), the same on every report.
 *  With a file: the button, with `note` (what the file holds: its sheets,
 *  its scope) behind a dark "i" tip beside it, and `warning` as one short
 *  muted line with an info icon under it, only when the file is not what the page counts (a
 *  sheet left out over a cap). The note is reference; the warning must stay
 *  on screen, or a user finds a sheet missing with no reason why.
 *  `href` null (a refused export): `note` alone as the line, amber when `warn`. */
export function ReportDownload({
  href,
  note,
  warning,
  warn = false,
  format = "xlsx",
  testId,
}: {
  href: string | null;
  note?: React.ReactNode;
  warning?: React.ReactNode;
  warn?: boolean;
  format?: "xlsx" | "csv";
  testId: string;
}) {
  if (!href) {
    return note ? (
      <p
        className={cn("m-0 text-[13px]", warn ? "text-apollo-amber" : "text-muted-foreground")}
        data-testid={`${testId}-download-note`}
      >
        {note}
      </p>
    ) : null;
  }
  return (
    <>
      <div className="flex items-center gap-2.5">
        {note && (
          <ClickTip body={note} side="left" className={TIP_DOT}>
            <span aria-hidden>i</span>
            {/* The trigger's accessible name, and what tests read: the tip itself mounts only when open. */}
            <span className="sr-only" data-testid={`${testId}-download-note`}>
              {note}
            </span>
          </ClickTip>
        )}
        <Button asChild variant="apollo">
          <a href={href} data-testid={`${testId}-download`}>
            <Download className="size-4" aria-hidden />
            Download .{format}
          </a>
        </Button>
      </div>
      {warning && (
        <p
          className="text-muted-foreground m-0 flex items-start gap-1.5 text-[12px] leading-[1.45] sm:justify-end"
          data-testid={`${testId}-download-warning`}
        >
          <Info className="mt-0.5 size-3.5 flex-none" aria-hidden />
          {/* Left-aligned, so the icon stays beside the first word when the line wraps. */}
          <span className="text-left">{warning}</span>
        </p>
      )}
    </>
  );
}

/** A body's definitions for the About drawer (`ReportRender.about`): a
 *  heading per term, stacked, in the drawer's own type. */
export function AboutEntries({
  entries,
  testId,
}: {
  entries: ReadonlyArray<readonly [string, React.ReactNode]>;
  testId?: string;
}) {
  return (
    <dl className="m-0 flex flex-col gap-4" data-testid={testId}>
      {entries.map(([term, def]) => (
        <div key={term}>
          <dt className="text-foreground mb-1 font-semibold">{term}</dt>
          <dd className="text-muted-foreground m-0">{def}</dd>
        </div>
      ))}
    </dl>
  );
}
