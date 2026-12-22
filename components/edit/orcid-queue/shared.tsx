"use client";

/**
 * Shared by the ORCID queue files: class constants, the shortcut hint, the
 * tier tone, the evidence meter, and the pure helpers over summaries and cards.
 */
import { createContext, useContext } from "react";

import {
  bandLabel,
  bandLevel,
  COMPETITOR_CAP_LEVEL,
  ORCID_EVIDENCE_REASON,
  ORCID_FIRST_LOOK_QUEUE_NOTE,
  tierLabel,
  weakKind,
  type OrcidQueueBand,
  type OrcidQueueCard,
  type OrcidQueueRow,
  type OrcidQueueFacetSummary,
} from "@/lib/edit/orcid-queue";
import { cn } from "@/lib/utils";

export type Outcome = "confirmed" | "dismissed" | "undone";

export const CARD =
  "bg-apollo-surface border-apollo-border-strong rounded-[var(--apollo-radius-card)] border";
export const LINK = "text-apollo-slate hover:underline";
export const EYEBROW =
  "text-muted-foreground text-[11.5px] font-semibold tracking-[0.08em] uppercase";
export const CHIP = "rounded-full px-2 py-px text-xs font-medium whitespace-nowrap";
export const MONO = "font-mono text-[0.92em]";

/** A keyboard-shortcut hint on a button. */
export function Kbd({
  children,
  tone = "light",
}: {
  children: React.ReactNode;
  tone?: "light" | "dark";
}) {
  return (
    <kbd
      aria-hidden
      className={cn(
        "ml-1.5 rounded border px-1 font-sans text-[10.5px] leading-[15px]",
        tone === "dark"
          ? "border-white/45 text-white/90"
          : "border-apollo-border-strong text-muted-foreground bg-apollo-surface",
      )}
    >
      {children}
    </kbd>
  );
}

export const pairKey = (cwid: string, orcid: string) => `${cwid}|${orcid}`;

/** One scholar's worth of the actor's own decisions, as the undo route takes
 *  them: the iD confirmed, and the iDs marked Not this person. */
export type UndoItem = { cwid: string; confirmed?: string; dismissed?: string[] };

/** Ignore single-key shortcuts while typing or with a modifier held. */
export function isTypingTarget(e: KeyboardEvent): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey) return true;
  return (
    e.target instanceof HTMLElement &&
    !!e.target.closest("input, textarea, select, [contenteditable]")
  );
}

/** Tier chip tone: one slate ramp by strength; a conflicting Weak is coral. */
export function tierTone(c: { band: OrcidQueueBand; competitor: boolean; nameAgrees: boolean }) {
  if (weakKind(c) === "conflicting")
    return "border-apollo-coral-tint-border bg-apollo-coral-tint text-apollo-coral-foreground";
  if (c.band === "strong" || c.band === "email_verified")
    return "border-apollo-slate bg-apollo-slate text-white";
  if (c.band === "moderate" || c.band === "shared_only")
    return "border-apollo-slate-tint-border bg-apollo-slate-tint-border text-apollo-slate";
  return "border-apollo-slate-tint-border bg-apollo-slate-tint text-apollo-slate";
}

/** `ORCID_COMPARE_VIEW` is on (the page's `compare` prop): the four-label
 *  evidence scale. A context, so every chip, meter and sentence under the queue
 *  reads the one value; false wherever nothing provides it. */
export const CompareView = createContext(false);
export const useCompareView = () => useContext(CompareView);

/** The tier chip. Under `ORCID_COMPARE_VIEW` a Strong or Moderate that got there
 *  another way carries its reason: as the chip's tooltip, or with `reason` as
 *  words beside it. */
export function TierChip({
  of: c,
  reason = false,
  className,
}: {
  of: { band: OrcidQueueBand; competitor: boolean; nameAgrees: boolean };
  reason?: boolean;
  className?: string;
}) {
  const compare = useCompareView();
  const why = compare ? ORCID_EVIDENCE_REASON[c.band] : undefined;
  return (
    <>
      <span className={cn(CHIP, "border", tierTone(c), className)} title={why}>
        {tierLabel(c, compare)}
      </span>
      {reason && why ? (
        <span className="text-muted-foreground text-[12.5px]" data-testid="orcid-queue-tier-reason">
          {why}
        </span>
      ) : null}
    </>
  );
}

/** One line beside the evidence label of a pair a librarian sent from the
 *  look-up and the weekly run has not scored yet (`detail.firstLook`). */
export function FirstLookNote({
  of: r,
  className,
}: {
  of: Pick<OrcidQueueRow, "detail">;
  className?: string;
}) {
  return r.detail?.firstLook ? (
    <span
      className={cn("text-muted-foreground block text-[12.5px]", className)}
      data-testid="orcid-queue-first-look"
    >
      {ORCID_FIRST_LOOK_QUEUE_NOTE}
    </span>
  ) : null;
}

/** A decision's extras: the other iDs it also rules out (v2), as "None of
 *  these" (v3) or as the scholar's own retired duplicates (v3 B2), or (v3 B2)
 *  an iD shared with another scholar: confirm it for them, or for neither. */
export type DecideOpts = {
  others?: OrcidQueueRow[];
  noneOfThese?: boolean;
  retire?: boolean;
  shared?: { cwid: string; name: string; belongs: boolean };
};
export const fmt = (n: number) => n.toLocaleString("en-US");
export const plural = (n: number, one: string, many = `${one}s`) =>
  `${fmt(n)} ${n === 1 ? one : many}`;
export const dateTime = (iso: string) =>
  new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

/** The scholar's open candidates: not decided on this page, not the ETL's. */
export const openRows = (card: OrcidQueueCard, outcomes: Record<string, Outcome>) =>
  card.candidates.filter((r) => !r.autoConfirmed && !outcomes[pairKey(r.cwid, r.orcid)]);

/** The actor decided one of the scholar's iDs on this page. */
export function decidedHere(s: OrcidQueueFacetSummary, outcomes: Record<string, Outcome>): boolean {
  return s.candidates.some((c) => {
    const o = outcomes[pairKey(s.cwid, c.orcid)];
    return o === "confirmed" || o === "dismissed";
  });
}

/** Decided: the ETL confirmed an iD, or every candidate was decided here, or
 *  one was confirmed here. Pure over the summary (the card may not be loaded). */
export function isResolved(s: OrcidQueueFacetSummary, outcomes: Record<string, Outcome>): boolean {
  const o = (orcid: string) => outcomes[pairKey(s.cwid, orcid)];
  if (s.candidates.some((c) => o(c.orcid) === "confirmed")) return true;
  if (s.autoConfirmed && !s.candidates.some((c) => o(c.orcid) === "undone")) return true;
  return s.candidates.length > 0 && s.candidates.every((c) => o(c.orcid) !== undefined);
}

/** The 5-step meter: filled to the band's level; with a competitor, the steps
 *  it blocks (above Moderate) are amber. */
export function EvidenceMeter({
  band,
  competitor,
  className,
}: {
  band: OrcidQueueBand;
  competitor: boolean;
  className?: string;
}) {
  const n = bandLevel(band);
  const compare = useCompareView();
  return (
    <span
      className={cn("inline-flex gap-[2px]", className)}
      role="img"
      aria-label={`${bandLabel(band, compare)}, ${n} of 5${competitor ? ", capped by a competitor" : ""}`}
      data-testid="orcid-queue-meter"
    >
      {[1, 2, 3, 4, 5].map((i) => (
        <span
          key={i}
          className={cn(
            "h-[14px] w-[6px] rounded-[1.5px]",
            i <= n
              ? "bg-apollo-slate"
              : competitor && i > COMPETITOR_CAP_LEVEL
                ? "bg-apollo-amber-tint border-apollo-amber-tint-border border"
                : "bg-apollo-rail-border",
          )}
        />
      ))}
    </span>
  );
}
