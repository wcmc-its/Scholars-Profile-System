"use client";

/**
 * The one-row toolbar over the revised Matcha list: the count, the filters that are on, the
 * sort, the Export menu, where the briefs stand, and the page's one primary button.
 */
import { useState } from "react";
import { Check, ChevronDown, Download, FileText } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ClickTip } from "@/components/ui/click-tip";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

export type FilterChip = { key: string; label: string; onRemove: () => void };

export type ExportEntry = { key: string; label: string; onSelect: () => void };

export type BriefStatus = {
  /** Every brief drafted for this request. */
  drafted: number;
  /** How many of the top `topN` people shown have one. */
  draftedInTop: number;
  /** How many of the people shown below the top `topN` have one. */
  draftedBelowTop: number;
  topN: number;
  drafting: number;
  failed: number;
  /** "Drafted Oct 3, 2026. ..." when the briefs were loaded from an earlier visit. */
  tip: string | null;
  /** The briefs predate these results. */
  stale: boolean;
};

export function ResultsToolbar({
  summary,
  chips,
  sort,
  onSort,
  fitLabel,
  exports,
  exportPending,
  exportError,
  briefs,
  draftButton,
  feedback,
}: {
  /** The count heading ("78 of 156 full-time faculty"). */
  summary: string;
  chips: readonly FilterChip[];
  sort: "fit" | "name";
  onSort: (next: "fit" | "name") => void;
  /** "Fit", or "Rank" under a purpose with no fit label. */
  fitLabel: string;
  /** Null: this purpose keeps results on screen, so there is no menu. */
  exports: readonly ExportEntry[] | null;
  exportPending: boolean;
  exportError: boolean;
  /** Null: briefs are not available to this sign-in. */
  briefs: BriefStatus | null;
  draftButton: React.ReactNode;
  /** Absent: feedback is not offered to this sign-in, so there is no button. */
  feedback?: { on: boolean; onToggle: () => void };
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const briefText = briefs
    ? briefs.drafted === 0
      ? "Briefs: none drafted"
      : `Briefs: ${briefs.draftedInTop} of ${briefs.topN}${
          briefs.draftedBelowTop > 0 ? `, ${briefs.draftedBelowTop} below` : ""
        }`
    : "";
  return (
    <div data-slot="matcha-toolbar" className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2.5">
      <div className="flex grow flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <h2 className="text-base font-semibold">{summary}</h2>
        {chips.length > 0 ? (
          <ul data-slot="matcha-active-filters" className="flex flex-wrap items-center gap-1.5">
            {chips.map((chip) => (
              <li
                key={chip.key}
                className="border-apollo-border-strong bg-apollo-surface-2 inline-flex items-center gap-1 rounded-full border py-0.5 pr-1 pl-2 text-xs"
              >
                <span className="max-w-[16rem] truncate">{chip.label}</span>
                <button
                  type="button"
                  aria-label={`Remove ${chip.label} filter`}
                  onClick={chip.onRemove}
                  className="text-muted-foreground hover:text-foreground leading-none"
                >
                  &times;
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {/* One right-aligned group that wraps as a unit: the count and chips take their own line
          above it when space is short, and the brief status never parts from the Draft button. */}
      <div
        data-slot="matcha-toolbar-actions"
        className="ml-auto flex flex-wrap items-center justify-end gap-x-4 gap-y-2.5"
      >
      {feedback ? (
        // One accessible name; only the visible label says which way it is.
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-slot="matcha-feedback-toggle"
          aria-label="Give feedback"
          aria-pressed={feedback.on}
          onClick={feedback.onToggle}
          className={
            feedback.on
              ? "border-[var(--apollo-slate)] bg-[var(--apollo-slate-tint)] font-medium text-[var(--apollo-slate)]"
              : undefined
          }
        >
          {feedback.on ? (
            <>
              <Check className="size-3.5" aria-hidden />
              Giving feedback
            </>
          ) : (
            "Give feedback"
          )}
        </Button>
      ) : null}
      <div role="group" aria-label="Sort researchers" className="flex items-center">
        <span className="text-muted-foreground mr-2 text-xs">Sort</span>
        {(
          [
            ["fit", fitLabel],
            ["name", "Name"],
          ] as const
        ).map(([key, label], i) => (
          <button
            key={key}
            type="button"
            aria-pressed={sort === key}
            onClick={() => onSort(key)}
            className={`relative border px-2.5 py-0.5 text-xs transition-colors ${
              i === 0 ? "rounded-l-full" : "-ml-px rounded-r-full"
            } ${
              sort === key
                ? "z-10 border-[var(--color-accent-slate)] bg-[var(--color-accent-slate)] text-white"
                : "border-border text-foreground/80 hover:border-[var(--color-accent-slate)]"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {exports && exports.length > 0 ? (
        <Popover open={menuOpen} onOpenChange={setMenuOpen}>
          <PopoverTrigger asChild>
            <Button type="button" variant="outline" size="sm" disabled={exportPending}>
              <Download className="size-3.5" />
              Export
              <ChevronDown className="size-3.5" aria-hidden />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-auto min-w-[220px] p-1">
            <ul data-slot="matcha-export-menu" className="flex flex-col">
              {exports.map((entry) => (
                <li key={entry.key}>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      entry.onSelect();
                    }}
                    className="hover:bg-apollo-surface-2 w-full rounded-md px-2.5 py-2 text-left text-[13px]"
                  >
                    {entry.label}
                  </button>
                </li>
              ))}
            </ul>
          </PopoverContent>
        </Popover>
      ) : null}
      {exportError ? (
        <span role="alert" className="text-destructive text-xs">
          Export failed. Try again.
        </span>
      ) : null}
      <div className="flex items-center gap-x-4">
      {briefs ? (
        <span
          role="status"
          data-slot="matcha-brief-toolbar"
          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-[5px] text-[13px] font-medium whitespace-nowrap ${
            briefs.drafted === 0
              ? "border-apollo-border bg-apollo-surface-2 text-muted-foreground"
              : "border-[var(--apollo-slate-tint-border)] bg-[var(--apollo-slate-tint)] text-[var(--apollo-slate)]"
          }`}
        >
          <FileText className="size-3.5 shrink-0" aria-hidden />
          {briefs.tip ? <ClickTip text={briefs.tip}>{briefText}</ClickTip> : briefText}
          {/* Only when the briefs predate these results: its own tip says so. */}
          {briefs.stale ? (
            <ClickTip
              label="Briefs are older than these results"
              text="These briefs were drafted before these results, so the records behind them may have changed. Redraft a brief to update it."
              className="text-apollo-amber"
            >
              <span aria-hidden>⚠</span>
            </ClickTip>
          ) : null}
          {briefs.drafting > 0 ? ` · ${briefs.drafting} drafting` : ""}
          {briefs.failed > 0 ? ` · ${briefs.failed} failed` : ""}
        </span>
      ) : null}
      {draftButton}
      </div>
      </div>
    </div>
  );
}
