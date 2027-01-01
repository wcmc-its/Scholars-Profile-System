"use client";

/**
 * "Grants for me" from the AI matches: one list, soonest deadline first, with the date and days left
 * in their own column. Nothing is moved down or hidden for being due soon. Broad calls fold away
 * under the list. The Recommended, Saved and Dismissed counts each open the list they count, so a
 * dismissed grant can be brought back after a reload.
 *
 * `GrantRecsCard` loads the data and saves the feedback; this only shows it.
 */
import { useState, type ReactNode } from "react";
import { X } from "lucide-react";

import { Caret } from "@/components/ui/caret";
import { HoverTooltip } from "@/components/ui/hover-tooltip";
import type { MyGrant } from "@/lib/grant-match/my-grants";
import { formatUsd } from "@/lib/match-display";

type View = "recommended" | "saved" | "dismissed";

export type GrantRowActions = {
  status: "saved" | "not_relevant" | null;
  error: string | null;
  toggleSaved: () => void;
  dismiss: () => void;
};

const SOON_DAYS = 14;

/** Today in New York, so the count doesn't change in the evening. YYYY-MM-DD. */
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });

export function daysLeft(dueDate: string, from = today()): number {
  return Math.round((Date.parse(dueDate) - Date.parse(from)) / 86_400_000);
}

function shortDate(dueDate: string, from = today()): string {
  // The year only when the month and day alone could be read as an earlier one.
  const year = daysLeft(dueDate, from) > 300 ? { year: "numeric" as const } : {};
  return new Date(dueDate).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC", ...year });
}

const DUE_KIND: Record<string, string> = {
  "letter of intent": "Letter of intent",
  "pre-proposal": "Pre-proposal",
  application: "Application",
  nomination: "Nomination",
  closing: "Listing closes",
};

function DueDate({ grant }: { grant: MyGrant }) {
  if (!grant.dueDate)
    return (
      <div className="text-muted-foreground text-sm">
        {grant.status === "forecasted" ? "Date not set yet" : "Any time"}
      </div>
    );
  const days = daysLeft(grant.dueDate);
  const kind = DUE_KIND[grant.dueDateKind ?? ""];
  // Past a year the date says enough.
  const left = days > 365 ? null : days <= 0 ? "Today" : days === 1 ? "1 day" : `${days} days`;
  const note = [left, grant.status === "forecasted" ? "expected" : null].filter(Boolean).join(", ");
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 sm:block">
      <div className={`font-medium whitespace-nowrap ${days <= SOON_DAYS ? "text-apollo-amber" : ""}`}>{shortDate(grant.dueDate)}</div>
      {note ? <div className="text-muted-foreground text-xs">{note}</div> : null}
      {kind ? <div className="text-muted-foreground text-xs">{kind}</div> : null}
    </div>
  );
}

const YOURS: Record<string, string> = {
  "Leads grant": "You lead",
  "Led grant": "You led",
  "Leads trial": "Your trial",
  "Led trial": "Your past trial",
  Paper: "Your paper",
};

/** "Based on 1 paper, 1 trial". */
function basedOn(evidence: MyGrant["evidence"]): string {
  const count = (noun: string) => {
    const n = evidence.filter((e) => e.kind.toLowerCase().endsWith(noun)).length;
    return n ? `${n} ${noun}${n === 1 ? "" : "s"}` : null;
  };
  const parts = ["paper", "grant", "trial"].map(count).filter(Boolean);
  return parts.length ? `Based on ${parts.join(", ")}` : "About this call";
}

function GrantRow({
  grant,
  self,
  actions,
  onDetailsOpen,
  onOutboundClick,
}: {
  grant: MyGrant;
  self: boolean;
  actions: GrantRowActions | null;
  onDetailsOpen: () => void;
  onOutboundClick: () => void;
}) {
  const [open, setOpen] = useState(false);
  // Undefined = not asked for yet, null = loading.
  const [synopsis, setSynopsis] = useState<string | null | undefined>(undefined);
  const saved = actions?.status === "saved";

  function toggle() {
    setOpen(!open);
    if (open) return;
    onDetailsOpen();
    if (synopsis !== undefined) return;
    setSynopsis(null);
    fetch(`/api/opportunities/${encodeURIComponent(grant.opportunityId)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: { synopsis?: string }) => setSynopsis(d.synopsis ?? ""))
      .catch(() => setSynopsis(""));
  }

  const facts = [
    grant.sponsor,
    grant.mechanism,
    grant.awardCeiling ? `up to ${formatUsd(grant.awardCeiling)}` : null,
  ].filter(Boolean);

  const titleClass = "text-[15px] leading-snug font-medium";

  return (
    <div className="border-border grid gap-x-4 gap-y-1 border-t py-3.5 sm:grid-cols-[6.5rem_minmax(0,1fr)_auto]">
      <DueDate grant={grant} />
      <div className="min-w-0">
        {grant.sourceUrl ? (
          <a
            href={grant.sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={onOutboundClick}
            className={`${titleClass} text-[var(--color-accent-slate)] underline-offset-4 hover:underline`}
          >
            {grant.title}
          </a>
        ) : (
          <span className={titleClass}>{grant.title}</span>
        )}
        <div className="text-muted-foreground mt-0.5 text-xs">{facts.join(" · ")}</div>
        <p className="mt-1.5 text-sm">{grant.about}</p>
        {grant.why ? (
          <p className="mt-1 text-sm">
            <span className="font-medium">{grant.stretch ? "Why, as a stretch:" : "Why:"}</span> {grant.why}
          </p>
        ) : null}
        {grant.who ? (
          <p className={`mt-1 text-xs ${grant.checkWho ? "text-apollo-amber" : "text-muted-foreground"}`}>
            {grant.checkWho ? "Check eligibility" : "Who can apply"}: {grant.who}
          </p>
        ) : null}
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          className="text-muted-foreground hover:text-foreground mt-1.5 inline-flex items-center gap-1 text-xs"
        >
          <Caret open={open} />
          {basedOn(grant.evidence)}
        </button>
        {open ? (
          <div className="border-border mt-1.5 ml-1.5 border-l pl-4 text-sm">
            {grant.evidence.length > 0 ? (
              <ul aria-label="Related work">
                {grant.evidence.map((e) => (
                  <li key={`${e.kind} ${e.title}`}>
                    <span className="text-muted-foreground">{self ? (YOURS[e.kind] ?? e.kind) : e.kind}:</span> {e.title}
                  </li>
                ))}
              </ul>
            ) : null}
            {synopsis === null ? (
              <p role="status" className="text-muted-foreground mt-2">
                Loading the summary…
              </p>
            ) : (
              <p className="mt-2 leading-relaxed">{synopsis || "No summary on file. Open the call to read more."}</p>
            )}
          </div>
        ) : null}
        {actions?.error ? (
          <div role="alert" className="text-destructive mt-1 text-sm">
            {actions.error}
          </div>
        ) : null}
      </div>
      {actions ? (
        <div className="flex items-start gap-1">
          {/* The name stays the same; the pressed state says whether it is saved. */}
          <button
            type="button"
            aria-pressed={saved}
            aria-label={`Save: ${grant.title}`}
            onClick={actions.toggleSaved}
            className={`h-9 rounded-md border px-3 text-sm ${
              saved
                ? "border-transparent bg-[var(--color-accent-slate)] text-white"
                : "border-border-strong hover:border-[var(--color-accent-slate)]"
            }`}
          >
            {saved ? "Saved ✓" : "Save"}
          </button>
          <HoverTooltip text="Not relevant">
            <button
              type="button"
              aria-label={`Not relevant: ${grant.title}`}
              onClick={actions.dismiss}
              className="text-muted-foreground hover:text-foreground inline-flex size-9 items-center justify-center rounded-md"
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          </HoverTooltip>
        </div>
      ) : null}
    </div>
  );
}

export function MyGrantsList({
  grants,
  partial,
  self,
  name,
  hiddenAtLoad,
  actionsFor,
  dismissedRow,
  track,
}: {
  grants: MyGrant[];
  /** Some grants haven't been read yet. */
  partial: boolean;
  /** The person is looking at their own list. */
  self: boolean;
  name: string;
  /** Dismissed before this load. One dismissed since stays in place, with Undo. */
  hiddenAtLoad: ReadonlySet<string>;
  /** Null when the viewer can't save or dismiss. */
  actionsFor: (id: string) => GrantRowActions | null;
  dismissedRow: (grant: MyGrant, focusUndo: boolean) => ReactNode;
  track: (event: string, id: string, position: number) => void;
}) {
  const [view, setView] = useState<View>("recommended");
  const [showBroad, setShowBroad] = useState(false);

  const status = (g: MyGrant) => actionsFor(g.opportunityId)?.status ?? null;
  const lists: Record<View, MyGrant[]> = {
    recommended: grants.filter((g) => status(g) !== "not_relevant"),
    saved: grants.filter((g) => status(g) === "saved"),
    dismissed: grants.filter((g) => status(g) === "not_relevant"),
  };
  const shown =
    view === "recommended"
      ? grants.filter((g) => status(g) !== "not_relevant" || !hiddenAtLoad.has(g.opportunityId))
      : lists[view];
  // Saved and dismissed grants are never folded away.
  const close = view === "recommended" ? shown.filter((g) => !g.broad) : shown;
  const broad = view === "recommended" ? shown.filter((g) => g.broad) : [];
  const nextBroad = broad.find((g) => g.dueDate)?.dueDate;

  const row = (g: MyGrant, position: number) => (
    <li key={g.opportunityId}>
      {status(g) === "not_relevant" ? (
        dismissedRow(g, view === "recommended")
      ) : (
        <GrantRow
          grant={g}
          self={self}
          actions={actionsFor(g.opportunityId)}
          onDetailsOpen={() => track("grant_rec_details_open", g.opportunityId, position)}
          onOutboundClick={() => track("grant_rec_outbound_click", g.opportunityId, position)}
        />
      )}
    </li>
  );

  const views: { key: View; label: string }[] = [{ key: "recommended", label: "Recommended" }];
  if (grants.length === 0 || actionsFor(grants[0].opportunityId))
    views.push({ key: "saved", label: "Saved" }, { key: "dismissed", label: "Dismissed" });

  return (
    <div>
      <div className="mb-3">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2">
          <h2 className="text-2xl font-bold tracking-tight">Grants for {self ? "me" : name}</h2>
          <div role="group" aria-label="Show" className="flex gap-4 text-sm">
            {views.map(({ key, label }) => (
              <button
                key={key}
                type="button"
                aria-pressed={view === key}
                onClick={() => setView(key)}
                className={
                  view === key
                    ? "border-b-2 border-[var(--color-accent-slate)] pb-0.5 font-medium"
                    : "text-muted-foreground hover:text-foreground border-b-2 border-transparent pb-0.5"
                }
              >
                {label} {lists[key].length}
              </button>
            ))}
          </div>
        </div>
        <p className="text-muted-foreground mt-1 text-sm">
          Matched by AI to {self ? "your" : "this person’s"} papers, grants and trials, soonest deadline first. Confirm
          eligibility with the sponsor.
          {partial ? " Not every open grant has been checked yet, so more may appear here." : ""}
        </p>
      </div>

      {shown.length === 0 ? (
        <p className="text-muted-foreground py-8 text-sm">
          {view === "saved"
            ? "Nothing saved yet."
            : view === "dismissed"
              ? "Nothing dismissed."
              : "No strong matches among the grants checked so far."}
        </p>
      ) : null}
      {close.length > 0 ? <ul>{close.map(row)}</ul> : null}
      {broad.length > 0 ? (
        <section className="border-border border-t pt-3.5" aria-label="Broad calls and programs">
          <button
            type="button"
            onClick={() => setShowBroad(!showBroad)}
            aria-expanded={showBroad}
            className="inline-flex flex-wrap items-baseline gap-x-1.5 text-left text-[15px] font-medium"
          >
            <Caret open={showBroad} className="text-muted-foreground" />
            Broad calls and programs
            <span className="text-muted-foreground text-xs font-normal">
              {broad.length}
              {nextBroad ? `, next due ${shortDate(nextBroad)}` : ""}
            </span>
          </button>
          {showBroad ? (
            <>
              <p className="text-muted-foreground mt-1 text-sm">
                These fit many of our faculty, or are led by a center, network or training program.
              </p>
              <ul className="mt-2">{broad.map((g, i) => row(g, close.length + i))}</ul>
            </>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
