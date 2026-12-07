"use client";

/** The ORCID queue's scholar list (left pane) and its memoized row. */
import { Check, ChevronDown, Lock } from "lucide-react";
import { memo, useState } from "react";

import {
  CARD,
  decidedHere,
  fmt,
  isResolved,
  MONO,
  type Outcome,
  pairKey,
  plural,
  TierChip,
} from "@/components/edit/orcid-queue/shared";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  ORCID_QUEUE_SORT_LABEL,
  ORCID_QUEUE_SORTS,
  weakKind,
  type OrcidQueueSort,
  type OrcidQueueSummary,
} from "@/lib/edit/orcid-queue";
import { cn } from "@/lib/utils";

export function ScholarList({
  list,
  current,
  outcomes,
  sort,
  onSort,
  onSelect,
  collapsed = false,
  onExpand,
}: {
  /** `ORCID_IDENTITY_DRAWER`: folded to a rail while the drawer is open on a
   *  narrow window; `onExpand` brings the list back. */
  collapsed?: boolean;
  onExpand?: () => void;
  list: OrcidQueueSummary[];
  current: OrcidQueueSummary | null;
  outcomes: Record<string, Outcome>;
  sort: OrcidQueueSort;
  onSort: (s: OrcidQueueSort) => void;
  onSelect: (cwid: string) => void;
}) {
  const [sortOpen, setSortOpen] = useState(false);
  const decided = list.filter((s) => decidedHere(s, outcomes)).length;
  const left = list.filter((s) => !isResolved(s, outcomes)).length;
  if (collapsed)
    return (
      <aside
        className={cn(
          CARD,
          "bg-apollo-surface-2 flex flex-col items-center gap-2 py-3 lg:sticky lg:top-[72px]",
        )}
        data-testid="orcid-queue-list-rail"
      >
        <button
          type="button"
          onClick={onExpand}
          className="text-muted-foreground hover:text-foreground text-[16px] leading-none"
          aria-label="Show the scholar list"
          data-testid="orcid-queue-list-expand"
        >
          »
        </button>
        <span className="text-center text-[12px] leading-tight font-semibold tabular-nums">
          {fmt(left)}
          <br />
          left
        </span>
      </aside>
    );
  return (
    <aside
      className={cn(CARD, "bg-apollo-surface-2 overflow-hidden lg:sticky lg:top-[72px]")}
      data-testid="orcid-queue-list"
    >
      <div className="border-apollo-border flex flex-col gap-1.5 border-b px-4 pt-3.5 pb-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13.5px] font-semibold" data-testid="orcid-queue-count">
            {fmt(left)} left
          </span>
          <span className="text-muted-foreground flex items-center gap-1 text-[12px]">
            <kbd className="border-apollo-border-strong bg-apollo-surface rounded border px-1.5 font-sans text-[11px]">
              J
            </kbd>
            <kbd className="border-apollo-border-strong bg-apollo-surface rounded border px-1.5 font-sans text-[11px]">
              K
            </kbd>
            to move
          </span>
        </div>
        <span className="bg-apollo-rail-border h-[3px] overflow-hidden rounded-full" aria-hidden>
          <span
            className="bg-apollo-slate block h-full"
            style={{ width: `${decided + left > 0 ? (decided / (decided + left)) * 100 : 0}%` }}
          />
        </span>
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground text-[12.5px]" data-testid="orcid-queue-decided">
            {fmt(decided)} decided this session
          </span>
          <Popover open={sortOpen} onOpenChange={setSortOpen}>
            <PopoverTrigger
              className="text-muted-foreground inline-flex w-max items-center gap-1 text-[12.5px]"
              data-testid="orcid-queue-sort"
            >
              Sort:{" "}
              <span className="text-foreground font-semibold">
                {ORCID_QUEUE_SORT_LABEL[sort].label}
              </span>
              <ChevronDown className="size-3.5" strokeWidth={2.4} aria-hidden />
            </PopoverTrigger>
            <PopoverContent
              align="start"
              className="border-apollo-border-strong bg-apollo-surface flex w-[300px] flex-col rounded-[10px] p-1"
            >
              {ORCID_QUEUE_SORTS.map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => {
                    onSort(k);
                    setSortOpen(false);
                  }}
                  className={cn(
                    "flex items-start gap-2 rounded-md px-2.5 py-2 text-left",
                    sort === k ? "bg-apollo-slate-tint" : "hover:bg-apollo-surface-2",
                  )}
                  data-testid={`orcid-queue-sort-${k}`}
                >
                  <Check
                    className={cn(
                      "mt-0.5 size-3.5 shrink-0",
                      sort === k ? "opacity-100" : "opacity-0",
                    )}
                    aria-hidden
                  />
                  <span className="flex flex-col">
                    <span className="text-[13.5px] font-medium">
                      {ORCID_QUEUE_SORT_LABEL[k].label}
                    </span>
                    <span className="text-muted-foreground text-[12px]">
                      {ORCID_QUEUE_SORT_LABEL[k].hint}
                    </span>
                  </span>
                </button>
              ))}
            </PopoverContent>
          </Popover>
        </div>
      </div>
      <div
        className="max-h-[calc(100vh-170px)] overflow-y-auto"
        role="listbox"
        aria-label="Scholars"
      >
        {list.map((s) => (
          <ScholarListRow
            key={s.cwid}
            s={s}
            selected={s.cwid === current?.cwid}
            resolved={isResolved(s, outcomes)}
            here={decidedHere(s, outcomes)}
            confirmedHere={s.candidates.some(
              (c) => outcomes[pairKey(s.cwid, c.orcid)] === "confirmed",
            )}
            decidedSomeHere={s.candidates.some((c) => !!outcomes[pairKey(s.cwid, c.orcid)])}
            onSelect={onSelect}
          />
        ))}
      </div>
    </aside>
  );
}

/** One list row. Memoized: selecting a scholar or deciding a pair re-renders only the rows
 *  whose props changed, not the whole queue (6,500+ rows in prod; on 2026-11-22 a selection
 *  froze the main thread for ~1.1s). Props are primitives plus the summary object, whose
 *  identity `list` preserves. */
const ScholarListRow = memo(function ScholarListRow({
  s,
  selected,
  resolved,
  here,
  confirmedHere,
  decidedSomeHere,
  onSelect,
}: {
  s: OrcidQueueSummary;
  selected: boolean;
  resolved: boolean;
  here: boolean;
  confirmedHere: boolean;
  decidedSomeHere: boolean;
  onSelect: (cwid: string) => void;
}) {
  const best = s.candidates[0];
  return (
    <button
      key={s.cwid}
      type="button"
      role="option"
      aria-selected={selected}
      onClick={() => onSelect(s.cwid)}
      className={cn(
        // content-visibility: the browser skips layout/paint for off-screen rows (thousands).
        "border-apollo-border flex w-full items-start gap-3 border-b border-l-[3px] px-4 py-3 text-left [contain-intrinsic-size:auto_84px] [content-visibility:auto]",
        here && !selected && "bg-apollo-surface-2",
        selected
          ? "border-l-apollo-slate bg-apollo-slate-tint"
          : "hover:bg-apollo-surface border-l-transparent",
      )}
      data-testid={`orcid-queue-item-${s.cwid}`}
    >
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-start justify-between gap-2">
          <span
            className={cn(
              "truncate text-[14px]",
              selected ? "font-semibold" : "font-medium",
              here && "text-muted-foreground line-through",
            )}
          >
            {s.name}
          </span>
          {here ? (
            <span
              className="text-muted-foreground flex shrink-0 items-center gap-1 text-[12px]"
              data-testid="orcid-queue-item-outcome"
            >
              {confirmedHere ? (
                <>
                  <Check className="size-3" aria-hidden /> Confirmed
                </>
              ) : (
                "Not this person"
              )}
            </span>
          ) : best ? (
            <TierChip of={best} className="shrink-0" />
          ) : null}
        </span>
        <span className="text-muted-foreground truncate text-[12.5px]">
          {s.department ? `${s.department} · ` : ""}
          <span className={MONO}>{s.cwid}</span>
        </span>
        <span
          className={cn(
            "flex flex-wrap items-center gap-1.5 text-[12.5px] tabular-nums",
            !resolved && best && weakKind(best) === "conflicting"
              ? "text-apollo-coral-foreground"
              : "text-muted-foreground",
          )}
          data-testid="orcid-queue-item-summary"
        >
          {resolved
            ? s.autoConfirmed && !decidedSomeHere
              ? "Confirmed by email · automatic"
              : "Decided"
            : best
              ? `${
                  best.worksTotal === 0
                    ? "No works on ORCID"
                    : `${fmt(best.shared)}/${fmt(best.worksTotal)} shared`
                } · ${plural(s.candidates.length, "iD")}`
              : plural(s.candidates.length, "candidate iD")}
          {s.conflict ? (
            <span className="border-apollo-border-strong inline-flex items-center gap-1 rounded border px-1.5 text-[11px]">
              <Lock className="size-2.5" aria-hidden />
              iD on file
            </span>
          ) : null}
        </span>
      </span>
    </button>
  );
});
