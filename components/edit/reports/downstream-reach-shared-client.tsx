"use client";

/**
 * A Shared reach row's toggles (spec G3): the shared count, one chip per type
 * the pair shares, the dashed "also N systematic reviews" chip, and "Show all
 * N". Each is a button (`aria-expanded`) that opens, inside the row, exactly
 * the documents it counts; another switches the list, the open one closes it.
 * The lists are drawn on the server (`downstream-reach-shared.tsx`) and passed
 * in, so nothing here fetches or reaches `@/lib/db`.
 */
import { useId, useState, type ReactNode } from "react";

// Types only: the report module is server code (`@/lib/db`).
import type { ReachType } from "@/lib/edit/downstream-reach-report";
import { cn } from "@/lib/utils";

const LINK = "text-apollo-slate hover:underline";

export type SharedChip = {
  type: ReachType;
  /** "2 trials"; for systematic reviews, "also 3 systematic reviews". */
  label: string;
  /** What the chip says it opens, for a screen reader. */
  aria: string;
  /** The pair's shared documents of this type. */
  panel: ReactNode;
};

export function SharedPairToggles({
  who,
  shared,
  sharedAria,
  chips,
  reviews,
  hot,
  example,
  testId,
  oneName = false,
}: {
  /** The two names and org units, server-drawn. */
  who: ReactNode;
  /** The shared count: documents of the counted types. */
  shared: number;
  sharedAria: string;
  /** The counted types the pair shares, in the type order. */
  chips: SharedChip[];
  /** Shared systematic reviews: shown, not counted. */
  reviews: SharedChip | null;
  /** The cited-by filter's type: its chip is emphasized. */
  hot: ReachType | null;
  /** The example document's line, server-drawn. */
  example: ReactNode;
  testId: string;
  /** `who` is one line (the Bibliometrics tab names only the colleague):
   *  the count spans two rows so the chips sit right under the name. */
  oneName?: boolean;
}) {
  const panelId = useId();
  const [open, setOpen] = useState<ReachType | "all" | null>(null);
  const toggle = (k: ReachType | "all") => setOpen(open === k ? null : k);
  const panels =
    open === "all"
      ? chips
      : open === "review"
        ? reviews
          ? [reviews]
          : []
        : chips.filter((c) => c.type === open);
  const chip = (c: SharedChip, dashed: boolean) => (
    <button
      key={c.type}
      type="button"
      aria-expanded={open === c.type}
      aria-controls={panelId}
      aria-label={c.aria}
      onClick={() => toggle(c.type)}
      title={dashed ? "Shared systematic reviews are shown but not counted" : undefined}
      data-testid={`${testId}-chip-${c.type}`}
      className={cn(
        "min-h-[26px] rounded-full border px-2.5 py-0.5 text-xs whitespace-nowrap tabular-nums",
        dashed
          ? cn(
              "text-muted-foreground border-dashed",
              open === c.type ? "border-apollo-slate text-apollo-slate" : "border-apollo-border",
            )
          : c.type === hot
            ? "bg-apollo-slate border-apollo-slate font-semibold text-white"
            : open === c.type
              ? "border-apollo-slate text-apollo-slate bg-background"
              : "bg-apollo-surface-2 text-muted-foreground hover:border-apollo-slate hover:text-apollo-slate border-transparent",
      )}
    >
      {c.label}
    </button>
  );
  return (
    <article
      className="border-apollo-border grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1.5 border-b px-4 py-3.5"
      data-testid={testId}
    >
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm">{who}</div>
      <button
        type="button"
        className={cn("text-muted-foreground text-right text-xs leading-tight", oneName && "row-span-2")}
        aria-expanded={open === "all"}
        aria-controls={panelId}
        aria-label={sharedAria}
        onClick={() => toggle("all")}
        data-testid={`${testId}-shared`}
      >
        <b className="text-apollo-slate block text-[22px] font-semibold tabular-nums">
          {shared.toLocaleString()}
        </b>
        shared
      </button>
      <div className={cn("flex flex-wrap gap-1.5", !oneName && "col-span-2")} data-testid={`${testId}-chips`}>
        {chips.map((c) => chip(c, false))}
        {reviews && chip(reviews, true)}
      </div>
      {(example || shared > 1) && (
        <div className="col-span-2 flex items-start gap-2 text-[13px]">
          {example && (
            <div className="line-clamp-2 min-w-0" data-testid={`${testId}-example`}>
              {example}
            </div>
          )}
          {shared > 1 && (
            <button
              type="button"
              className={cn(LINK, "shrink-0 tabular-nums")}
              aria-expanded={open === "all"}
              aria-controls={panelId}
              onClick={() => toggle("all")}
              data-testid={`${testId}-show-all`}
            >
              {open === "all" ? "Hide list" : `Show all ${shared.toLocaleString()}`}
            </button>
          )}
        </div>
      )}
      <div id={panelId} aria-live="polite" className="col-span-2">
        {open && (
          <div
            className="border-apollo-border text-muted-foreground mt-1 border-l-[3px] py-1 pl-3 text-[13px]"
            data-testid={`${testId}-docs`}
          >
            {panels.map((c) => (
              <div key={c.type} className="mb-2">
                <div className="text-foreground font-semibold">{c.label}</div>
                {c.panel}
              </div>
            ))}
          </div>
        )}
      </div>
    </article>
  );
}
