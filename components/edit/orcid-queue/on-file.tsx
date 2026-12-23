"use client";

/**
 * The On file tab as the design draws it (`ORCID_COMPARE_VIEW`), in pieces the
 * Confirmed view (`confirmed.tsx`) mounts in place of its older ones:
 *
 *   - `WhyChips`: the "Why" row, one chip per reason, each a filter with the
 *     count of the rows it lists.
 *   - `OnFileList`: the list, grouped (by reason, by department, or not), each
 *     row a name, "Department · CWID" and the reason as a sentence.
 *   - `ThenNow`: the evidence when the iD was confirmed beside the evidence now.
 *   - `OnFileEvidence`: "Who does this iD belong to?", the scholar it is on
 *     file for beside another scholar who is a strong match for it, in the
 *     compare card's own cells; then each one's works by ReCiter status, the
 *     compare card's own block.
 *
 * Read-only: nothing here writes. The other scholar's name opens them in To
 * review; one outside a unit administrator's units stays a name. Also holds
 * the helpers both layouts of the card share. Imports only the pure
 * `@/lib/edit/orcid-confirmed` and `@/lib/edit/orcid-queue`.
 */
import { Check, ChevronDown, Lock } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";

import { CompetitorCallout, orcidDisplayName } from "@/components/edit/orcid-queue/candidate-row";
import { FlagForLibrary } from "@/components/edit/orcid-queue/flag-for-library";
import {
  BylineFact,
  EntriesFact,
  hasEntries,
  InstitutionsFact,
  type ListControl,
  type ListKey,
  listId,
  NameFact,
  Row,
  RpmRejected,
  SharedOf,
  TitleFact,
  titlesOf,
  type Which,
  WorksBlock,
} from "@/components/edit/orcid-queue/compare-card";
import {
  CHIP,
  dateTime,
  EvidenceMeter,
  EYEBROW,
  fmt,
  LINK,
  MONO,
  plural,
  TierChip,
} from "@/components/edit/orcid-queue/shared";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ORCID_URL_PREFIX } from "@/lib/edit/orcid";
import {
  howGroup,
  ORCID_CONFIRMED_GROUP_LABEL,
  ORCID_CONFIRMED_GROUPS,
  ORCID_CONFIRMED_HOW_GROUP_LABEL,
  ORCID_CONFIRMED_NOT_SCORED,
  ORCID_WHY_CHIPS,
  ORCID_WHY_OTHER_LABEL,
  isOrcidWhyChip,
  ORCID_WHY_LABEL,
  primaryWhy,
  recheckSentence,
  type OrcidAlsoFits,
  type OrcidConfirmedCard,
  type OrcidConfirmedGroup,
  type OrcidConfirmedGroupRows,
  type OrcidConfirmedListView,
  type OrcidConfirmedRow,
  type OrcidRecheckReasonDetail,
  type OrcidWhyChip,
} from "@/lib/edit/orcid-confirmed";
import {
  bandLabel,
  ORCID_EVIDENCE_LABEL,
  ORCID_EVIDENCE_REASON,
  pmCurateHref,
  tierLabel,
  type OrcidQueueRow,
} from "@/lib/edit/orcid-queue";
import { profilePath } from "@/lib/profile-url";
import { cn } from "@/lib/utils";

export type RecheckOutcome = "rechecked" | "removed" | "moved";

export const dateOnly = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

/** A person the card names: name then CWID, or the CWID once when no name
 *  resolved (the loader falls back to the CWID for someone with no scholar row). */
export function person(name: string, cwid: string | null): React.ReactNode {
  return name === cwid ? (
    <span className={MONO}>{cwid}</span>
  ) : (
    <>
      {name} <span className={MONO}>{cwid}</span>
    </>
  );
}

/** The "Also fits" scholar whose column the card shows: the one picked on this
 *  card's switch, else the strongest. Move names the same one. */
export function shownFit(
  data: OrcidConfirmedCard,
  picked: { of: string; cwid: string } | null,
): OrcidAlsoFits | undefined {
  const fits = data.alsoFits ?? [];
  return (
    fits.find((x) => picked?.of === data.card.cwid && x.cwid === picked.cwid) ?? fits[0]
  );
}

/** Who confirmed the iD on file, and how, as one sentence. `dated`: with the
 *  day it was confirmed. */
export function confirmedLine(c: OrcidConfirmedCard, dated = true): React.ReactNode {
  const f = c.card.onFile;
  const on = dated && f?.at ? ` on ${dateOnly(f.at)}` : "";
  const who = (role: string, anon: string) =>
    f?.byName ? (
      <>
        By {person(f.byName, f.by)}, {role}
        {on}
      </>
    ) : (
      `${anon}${on}`
    );
  switch (c.how) {
    case "librarian":
      return who("librarian, one at a time", "By a librarian, one at a time");
    case "bulk":
      return who("librarian, in Bulk review", "By a librarian, in Bulk review");
    case "unit_admin":
      return who("unit administrator", "By a unit administrator");
    case "proxy":
      return who("a proxy for the person", "By a proxy for the person");
    case "email_verified":
      return `Automatically, from a verified email on the ORCID record${on}`;
    case "authenticated":
      return `By the person, by signing in to ORCID${on}`;
    case "self":
      return `By the person, on their profile${on}`;
    default:
      return "Never confirmed. The iD came from WCM Identity.";
  }
}

/** The "Why" row: one reason at a time, each chip with the rows it lists.
 *  `rows`: the rows the other filters leave. */
export function WhyChips({
  rows,
  value,
  onChange,
}: {
  rows: readonly OrcidConfirmedRow[];
  value: OrcidWhyChip | "other" | null;
  onChange: (v: OrcidWhyChip | "other" | null) => void;
}) {
  const chip = (key: string, label: string, n: number, on: boolean, to: OrcidWhyChip | "other" | null) => (
    <button
      key={key}
      type="button"
      aria-pressed={on}
      onClick={() => onChange(to)}
      className={cn(
        "bg-apollo-surface inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12.5px]",
        on ? "border-[#2a2421] font-medium" : "border-apollo-border-strong",
      )}
      data-testid={`orcid-confirmed-why-${key}`}
    >
      {label}
      <span className="text-muted-foreground tabular-nums">{fmt(n)}</span>
    </button>
  );
  return (
    <div
      role="group"
      aria-label="Why"
      className="flex flex-wrap items-center gap-1.5"
      data-testid="orcid-confirmed-why"
    >
      <span className={cn(EYEBROW, "mr-1")}>Why</span>
      {chip("any", "Any reason", rows.length, value === null, null)}
      {ORCID_WHY_CHIPS.map((c) => {
        const n = rows.filter((r) => primaryWhy(r) === c).length;
        // Flags are rare: their chip shows only while there is one to see.
        if (c === "flagged" && n === 0 && value !== c) return null;
        // The chosen chip again: back to any reason.
        return chip(c, ORCID_WHY_LABEL[c], n, value === c, value === c ? null : c);
      })}
      {chip(
        "other",
        ORCID_WHY_OTHER_LABEL,
        rows.filter((r) => {
          const w = primaryWhy(r);
          return w !== null && !isOrcidWhyChip(w);
        }).length,
        value === "other",
        value === "other" ? null : "other",
      )}
    </div>
  );
}

export function OnFileList({
  groups,
  n,
  view,
  loading,
  failed,
  current,
  outcomes,
  movedTo,
  group,
  onGroup,
  session,
  sessionOnly,
  onSessionOnly,
  onSelect,
}: {
  /** By CWID: the full name of the scholar that person's iD was moved to. */
  movedTo: Record<string, string>;
  groups: OrcidConfirmedGroupRows[];
  /** The rows the filters leave, whether or not the session's are being shown. */
  n: number;
  view: OrcidConfirmedListView;
  loading: boolean;
  failed: boolean;
  current: OrcidConfirmedRow | null;
  outcomes: Record<string, RecheckOutcome>;
  group: OrcidConfirmedGroup;
  onGroup: (g: OrcidConfirmedGroup) => void;
  /** iDs decided here since the page loaded, among the rows of this list. */
  session: number;
  /** Only those rows are listed. */
  sessionOnly: boolean;
  onSessionOnly: (on: boolean) => void;
  onSelect: (cwid: string) => void;
}) {
  const [groupOpen, setGroupOpen] = useState(false);
  const count = view === "recheck" ? `${fmt(n)} to recheck` : `${fmt(n)} on file`;
  return (
    <aside
      className="bg-apollo-surface-2 border-apollo-border-strong overflow-hidden rounded-[var(--apollo-radius-card)] border lg:sticky lg:top-[72px]"
      data-testid="orcid-confirmed-list"
    >
      <div className="border-apollo-border flex flex-col gap-1.5 border-b px-4 pt-3.5 pb-2.5">
        <span className="text-[13.5px] font-semibold">
          {loading || failed ? (
            <span data-testid="orcid-confirmed-count">{loading ? "Loading…" : "Not loaded"}</span>
          ) : (
            <>
              {sessionOnly ? (
                // Back to the list this number counts.
                <button
                  type="button"
                  onClick={() => onSessionOnly(false)}
                  className={LINK}
                  data-testid="orcid-confirmed-count"
                >
                  {count}
                </button>
              ) : (
                <span data-testid="orcid-confirmed-count">{count}</span>
              )}
              <span className="text-muted-foreground font-normal"> · </span>
              <button
                type="button"
                aria-pressed={sessionOnly}
                disabled={session === 0}
                onClick={() => onSessionOnly(!sessionOnly)}
                className={cn(
                  "font-normal",
                  session === 0 ? "text-muted-foreground" : LINK,
                  sessionOnly && "font-semibold",
                )}
                data-testid="orcid-confirmed-session"
              >
                {fmt(session)} rechecked this session
              </button>
            </>
          )}
        </span>
        <Popover open={groupOpen} onOpenChange={setGroupOpen}>
          <PopoverTrigger
            className="text-muted-foreground inline-flex w-max items-center gap-1 text-[12.5px]"
            data-testid="orcid-confirmed-sort"
          >
            Group:{" "}
            <span className="text-foreground font-semibold">
              {ORCID_CONFIRMED_GROUP_LABEL[group].label}
            </span>
            <ChevronDown className="size-3.5" strokeWidth={2.4} aria-hidden />
          </PopoverTrigger>
          <PopoverContent
            align="start"
            className="border-apollo-border-strong bg-apollo-surface flex w-[300px] flex-col rounded-[10px] p-1"
          >
            {ORCID_CONFIRMED_GROUPS.map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => {
                  onGroup(k);
                  setGroupOpen(false);
                }}
                className={cn(
                  "flex items-start gap-2 rounded-md px-2.5 py-2 text-left",
                  group === k ? "bg-apollo-slate-tint" : "hover:bg-apollo-surface-2",
                )}
                data-testid={`orcid-confirmed-sort-${k}`}
              >
                <Check
                  className={cn("mt-0.5 size-3.5 shrink-0", group === k ? "opacity-100" : "opacity-0")}
                  aria-hidden
                />
                <span className="flex flex-col">
                  <span className="text-[13.5px] font-medium">
                    {ORCID_CONFIRMED_GROUP_LABEL[k].label}
                  </span>
                  <span className="text-muted-foreground text-[12px]">
                    {ORCID_CONFIRMED_GROUP_LABEL[k].hint}
                  </span>
                </span>
              </button>
            ))}
          </PopoverContent>
        </Popover>
      </div>
      <div
        className="max-h-[calc(100vh-170px)] overflow-y-auto"
        role="listbox"
        aria-label={view === "recheck" ? "iDs to recheck" : "iDs on file"}
      >
        {groups.map((g) => {
          const items = g.rows.map((r) => (
            <OnFileListRow
              key={r.cwid}
              r={r}
              selected={r.cwid === current?.cwid}
              outcome={outcomes[r.cwid] ?? null}
              movedTo={movedTo[r.cwid] ?? null}
              onSelect={onSelect}
            />
          ));
          return g.label === null ? (
            items
          ) : (
            <div key={g.key} role="group" aria-label={`${g.label}, ${fmt(g.rows.length)}`}>
              <div
                aria-hidden
                className={cn(EYEBROW, "border-apollo-border bg-apollo-rail border-b px-4 py-1.5")}
                data-testid={`orcid-confirmed-group-${g.key}`}
              >
                {g.label} · {fmt(g.rows.length)}
              </div>
              {items}
            </div>
          );
        })}
      </div>
    </aside>
  );
}

/** One list row: the name, "Department · CWID", then why it is here as a
 *  sentence (or, for an iD with no reason, how it was confirmed). Memoized:
 *  "All on file" is thousands of rows. */
const OnFileListRow = memo(function OnFileListRow({
  r,
  selected,
  outcome,
  movedTo,
  onSelect,
}: {
  r: OrcidConfirmedRow;
  selected: boolean;
  outcome: RecheckOutcome | null;
  movedTo: string | null;
  onSelect: (cwid: string) => void;
}) {
  const why = primaryWhy(r);
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      onClick={() => onSelect(r.cwid)}
      className={cn(
        "border-apollo-border flex w-full flex-col gap-0.5 border-b border-l-[3px] px-4 py-3 text-left [contain-intrinsic-size:auto_84px] [content-visibility:auto]",
        outcome && !selected && "bg-apollo-surface-2",
        selected
          ? "border-l-apollo-slate bg-apollo-slate-tint"
          : "hover:bg-apollo-surface border-l-transparent",
      )}
      data-testid={`orcid-confirmed-item-${r.cwid}`}
    >
      <span
        className={cn(
          "truncate text-[14px]",
          selected ? "font-semibold" : "font-medium",
          outcome && "text-muted-foreground line-through",
        )}
      >
        {r.name}
      </span>
      <span className="text-muted-foreground truncate text-[12.5px]">
        {r.department ?? "No department"} · <span className={MONO}>{r.cwid}</span>
      </span>
      <span className="text-[12.5px] text-[#3a3532]" data-testid="orcid-confirmed-item-evidence">
        {outcome ? (
          <span
            className="text-muted-foreground flex items-center gap-1"
            data-testid="orcid-confirmed-item-outcome"
          >
            {outcome === "rechecked" ? (
              <>
                <Check className="size-3" aria-hidden /> Still correct
              </>
            ) : outcome === "moved" ? (
              `Moved to ${movedTo}`
            ) : (
              "Removed"
            )}
          </span>
        ) : why ? (
          <span data-testid="orcid-confirmed-item-reasons">
            {recheckSentence(why, r.why, r.band ? tierLabel({ ...r, band: r.band }, true) : null)}
            {r.reasons.length > 1 ? (
              <span className="text-muted-foreground"> · +{r.reasons.length - 1} more</span>
            ) : null}
          </span>
        ) : (
          <span className="text-muted-foreground">
            {ORCID_CONFIRMED_HOW_GROUP_LABEL[howGroup(r.how)]}
            {r.at ? ` · ${dateOnly(r.at)}` : ""}
            {r.rechecked ? " · rechecked" : ""}
          </span>
        )}
      </span>
    </button>
  );
});

const PANEL = "border-apollo-border-strong flex min-w-0 flex-1 flex-col gap-1.5 rounded-[10px] border px-3.5 py-3";

/** "4 shared works, name agreed, no competitor.": the facts the decision's
 *  audit row kept (the papers themselves were not kept). */
function thenSentence(t: NonNullable<OrcidConfirmedCard["then"]>): string {
  const facts = [
    t.shared === null ? null : t.shared > 0 ? plural(t.shared, "shared work") : "no shared works",
    t.nameAgrees === null ? null : t.nameAgrees ? "name agreed" : "name differed",
    t.competitor === null ? null : t.competitor ? "a competitor" : "no competitor",
  ].filter(Boolean);
  if (facts.length === 0) return "";
  const s = facts.join(", ");
  return `${s.charAt(0).toUpperCase()}${s.slice(1)}.`;
}

/** One reason as a clause of the "Now" sentence. */
function nowClause(
  r: OrcidRecheckReasonDetail,
  data: OrcidConfirmedCard,
  scored: OrcidQueueRow | undefined,
): string {
  const d = scored?.detail;
  switch (r.code) {
    case "flagged":
      return r.note
        ? `a unit administrator flagged it: “${r.note}”`
        : "a unit administrator asked a librarian to look at it";
    case "other_strong": {
      const top = data.alsoFits?.[0]?.row;
      return top && scored && top.shared * 2 > scored.worksTotal
        ? "another scholar holds most of the record’s works"
        : "another scholar is a strong match for this iD";
    }
    case "rejected": {
      const n = d?.rpmRejected || d?.byline?.rejected || 0;
      return n > 0
        ? `ReCiter rejected ${fmt(n)} of its papers for this person`
        : "ReCiter rejected papers that carry it for this person";
    }
    case "empty":
      return data.then?.worksTotal
        ? `the record has no works now, down from ${fmt(data.then.worksTotal)}`
        : "the record has no works now";
    case "name_only":
      return "it was found by the ORCID name search and nothing else";
    case "contested":
      return "another scholar or iD competes for its papers";
    case "weak":
      return `the evidence is now ${scored ? tierLabel(scored, true) : bandLabel("weak", true)}`;
    default:
      return "no source suggests this iD for this person any more";
  }
}

/** The evidence the iD was confirmed on, beside the evidence now. Without the
 *  facts of the decision (the person's own confirm, the ETL's, an Identity
 *  value, an older decision) the left side is who, how and when, and the right
 *  counts reasons, not changes. */
export function ThenNow({ data }: { data: OrcidConfirmedCard }) {
  const f = data.card.onFile!;
  const scored = data.card.candidates[0];
  const then = data.then;
  const keptFacts = !!then && then.shared !== null;
  const clauses = data.reasons.map((r) => nowClause(r, data, scored));
  const said =
    clauses.length > 1
      ? `${clauses.slice(0, -1).join(", ")}, and ${clauses[clauses.length - 1]}`
      : (clauses[0] ?? "");
  return (
    <div className="flex flex-col gap-2 text-[13.5px]">
      <div className="flex flex-wrap items-stretch gap-2.5">
        <div className={PANEL} data-testid="orcid-confirmed-then">
          <span className={EYEBROW}>
            {f.at ? `When confirmed · ${dateOnly(f.at)}` : "When confirmed"}
          </span>
          {then ? (
            <>
              <span className="flex flex-wrap items-center gap-2">
                <EvidenceMeter band={then.band} competitor={then.competitor === true} />
                <span className="font-medium">
                  {/* Thin or Conflicting only where the decision kept the two facts that tell them apart. */}
                  {then.nameAgrees !== null && then.competitor !== null
                    ? tierLabel(
                        { band: then.band, competitor: then.competitor, nameAgrees: then.nameAgrees },
                        true,
                      )
                    : ORCID_EVIDENCE_LABEL[then.band]}
                </span>
                {ORCID_EVIDENCE_REASON[then.band] ? (
                  <span className="text-muted-foreground text-[12.5px]">
                    {ORCID_EVIDENCE_REASON[then.band]}
                  </span>
                ) : null}
              </span>
              {thenSentence(then) ? <span>{thenSentence(then)}</span> : null}
            </>
          ) : null}
          <span className="text-muted-foreground" data-testid="orcid-confirmed-how">
            {confirmedLine(data, false)}
          </span>
        </div>
        <span className="text-muted-foreground self-center text-[18px]" aria-hidden>
          →
        </span>
        <div className={PANEL} data-testid="orcid-confirmed-now">
          <span className={EYEBROW}>
            {data.scoredAt ? `Now · scored ${dateOnly(data.scoredAt)}` : "Now"}
          </span>
          {scored ? (
            <span className="flex flex-wrap items-center gap-2">
              <EvidenceMeter band={scored.band} competitor={scored.competitor} />
              <TierChip of={scored} reason />
            </span>
          ) : (
            <span>
              {ORCID_CONFIRMED_NOT_SCORED}
              <span className="text-muted-foreground">
                {" "}
                · the weekly evidence run has not scored this iD
              </span>
            </span>
          )}
          {clauses.length > 0 ? (
            <span data-testid="orcid-confirmed-reasons">
              {keptFacts
                ? `${plural(clauses.length, "thing")} changed: `
                : `${plural(clauses.length, "reason")} to recheck: `}
              {said}.
            </span>
          ) : null}
        </div>
      </div>
      {data.recheckedAt ? (
        <span className="text-muted-foreground" data-testid="orcid-confirmed-rechecked">
          Marked still correct
          {data.recheckedByName ? <> by {person(data.recheckedByName, data.recheckedBy)}</> : null} on{" "}
          {dateTime(data.recheckedAt)}
          {data.rechecked ? "" : ". The evidence has changed since."}
        </span>
      ) : null}
    </div>
  );
}

const HEAD = "border-apollo-border flex min-w-0 flex-col gap-1.5 border-l px-3.5 py-3";

/** What ReCiter rejected: the record's works it rejected for the scholar (the
 *  count opens their list), and the papers that carry the iD it rejected. */
function RejectedFact({
  row: x,
  which: w,
  pm,
  ctl,
}: {
  row: OrcidQueueRow;
  which: Which;
  pm: string | null;
  ctl: ListControl;
}) {
  const ws = x.detail?.workStatus;
  const onRecord = ws?.reciterRead ? (ws.counts.rejected ?? 0) : 0;
  const carried = x.detail?.rpmRejected ?? 0;
  return onRecord === 0 && carried === 0 ? (
    <span className="text-muted-foreground">{ws && !ws.reciterRead ? "Not read on the last run" : "None"}</span>
  ) : (
    <span className="flex flex-col gap-1">
      {onRecord > 0 ? (
        <span>
          <button
            type="button"
            onClick={() => ctl.list("rejected", w)}
            {...ctl.opens("rejected", w)}
            className={cn(LINK, "font-semibold")}
            data-testid={`orcid-confirmed-rejected-${w}`}
          >
            {plural(onRecord, "paper")}
          </button>{" "}
          on the record
        </span>
      ) : null}
      <RpmRejected row={x} which={w} pm={pm} />
    </span>
  );
}

/** "dkk3020 · 48 publications": the count opens the scholar's publications. */
function CwidFact({
  cwid,
  slug,
  total,
  pmBaseUrl,
  testId,
}: {
  cwid: string;
  slug: string | null;
  total: number;
  pmBaseUrl: string | null;
  testId: string;
}) {
  const href = pmCurateHref(pmBaseUrl, cwid) ?? (slug ? profilePath(slug) : null);
  return (
    <span>
      <span className={MONO}>{cwid}</span> ·{" "}
      {href ? (
        <a href={href} target="_blank" rel="noreferrer" className={LINK} data-testid={testId}>
          {plural(total, "publication")}
        </a>
      ) : (
        plural(total, "publication")
      )}
    </span>
  );
}

/**
 * "Who does this iD belong to?": the scholar the iD is on file for beside
 * another scholar who is a strong match for it (the strongest; the rest are a
 * switch), each from their own stored evidence for the iD, in the compare
 * card's cells. One side when nobody else fits. Then each one's works by
 * ReCiter status, rejected first. Read-only.
 */
export function OnFileEvidence({
  data,
  fit,
  onFit,
  pmBaseUrl,
  onOpenScholar,
  onLookupScholar,
}: {
  data: OrcidConfirmedCard;
  /** The other scholar whose column is showing (`shownFit`), and the switch. */
  fit: OrcidAlsoFits | undefined;
  onFit: (cwid: string) => void;
  pmBaseUrl: string | null;
  /** Open another scholar who is a strong match: they have an open iD in To review. */
  onOpenScholar: (cwid: string) => void;
  /** `ORCID_LOOKUP`: look a competing scholar up, wherever they are. */
  onLookupScholar?: (cwid: string) => void;
}) {
  const { card } = data;
  const f = card.onFile!;
  const scored = card.candidates[0];
  const fits = data.alsoFits ?? [];
  /** The other strong matches the card has no column for: those outside a unit
   *  administrator's units (unnamed), and all of them when the iD is unscored. */
  const outside = data.reasons
    .flatMap((r) => r.others ?? [])
    .filter((o) => o.outOfScope || !scored);

  const [listed, setListed] = useState<{ k: ListKey; w: Which } | null>(null);
  const [jump, setJump] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (jump === 0) return;
    listRef.current?.focus({ preventScroll: true });
    listRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [jump]);
  const ctl: ListControl = {
    list: (k, w) => {
      setListed({ k, w });
      setJump((n) => n + 1);
    },
    opens: (k, w) => {
      const isOpen = (listed?.k === k && listed.w === w) || k === "rejected";
      return { "aria-expanded": isOpen, "aria-controls": isOpen ? listId(k, w) : undefined };
    },
  };
  const works = (x: OrcidQueueRow, w: Which, heading: React.ReactNode, of: { cwid: string; total: number }) => (
    <WorksBlock
      row={x}
      which={w}
      heading={heading}
      cwid={of.cwid}
      pmBaseUrl={pmBaseUrl}
      ofTheirs={null}
      reciterTotal={of.total}
      listed={listed?.w === w ? listed.k : null}
      onListed={(k) => setListed(k ? { k, w } : null)}
      listRef={listRef}
    />
  );
  const shared = (x: OrcidQueueRow, w: Which, who: string) => (
    <span className="flex min-w-0 flex-col gap-1 tabular-nums">
      <SharedOf
        row={x}
        onOpen={() => ctl.list("accepted", w)}
        openLabel={`${fmt(x.shared)} shared with ${who}: list them`}
      />
    </span>
  );
  const pm = pmCurateHref(pmBaseUrl, card.cwid);
  const fitPm = fit ? pmCurateHref(pmBaseUrl, fit.cwid) : null;
  const recordName = f.name ?? (scored ? orcidDisplayName(scored).main : null);
  if (!scored && outside.length === 0) return null;

  return (
    <div className="border-apollo-border flex flex-col gap-3.5 border-t px-7 py-5 text-[13.5px]">
      {outside.length > 0 ? (
        <ul
          className="bg-apollo-coral-tint text-apollo-coral-foreground m-0 flex list-none flex-col gap-1 rounded-lg px-3.5 py-2.5"
          data-testid="orcid-confirmed-outside"
        >
          {outside.map((o, i) => {
            const cwid = o.cwid;
            return cwid === null ? (
              <li key={`outside-${i}`} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                Someone outside your units is a strong match for this iD.
                {i === outside.findIndex((x) => x.cwid === null) ? (
                  <FlagForLibrary cwid={card.cwid} orcid={f.orcid} />
                ) : null}
              </li>
            ) : (
              <li key={cwid}>
                Another person, <b className="font-semibold">{o.name}</b>{" "}
                <span className={MONO}>{cwid}</span>
                {o.department ? ` (${o.department})` : ""}, is a strong match for this iD.{" "}
                <button
                  type="button"
                  onClick={() => onOpenScholar(cwid)}
                  className="font-medium underline"
                  data-testid={`orcid-confirmed-open-${cwid}`}
                >
                  Open them in To review
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}

      {scored ? (
        <>
          <div
            role="table"
            aria-label={
              fit
                ? "The scholar the iD is on file for and another scholar it fits, side by side"
                : "The scholar the iD is on file for"
            }
            className="border-apollo-border-strong overflow-clip rounded-[10px] border"
            data-testid="orcid-confirmed-whose"
          >
            <div className="bg-apollo-surface-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-3.5 py-2.5">
              <span>
                <span className="font-medium">
                  Who does <span className={cn(MONO, "font-normal")}>{f.orcid}</span> belong to?
                </span>{" "}
                <span className="text-muted-foreground">
                  Name on ORCID: {recordName ?? "not public"} · {plural(scored.worksTotal, "work")}
                </span>
              </span>
              <a
                href={`${ORCID_URL_PREFIX}${f.orcid}`}
                target="_blank"
                rel="noreferrer"
                className={LINK}
                data-testid="orcid-confirmed-record"
              >
                Open record ↗
              </a>
            </div>
            {fits.length > 1 ? (
              <div
                className="border-apollo-border flex flex-wrap items-center gap-x-2 gap-y-1 border-t px-3.5 py-2"
                data-testid="orcid-confirmed-fits"
              >
                <span className="text-muted-foreground">
                  {plural(fits.length, "other scholar")} fit this iD. Compare with
                </span>
                {fits.map((x) => (
                  <button
                    key={x.cwid}
                    type="button"
                    aria-pressed={x.cwid === fit?.cwid}
                    onClick={() => onFit(x.cwid)}
                    className={cn(
                      "rounded-full border px-2.5 py-0.5 text-[12.5px]",
                      x.cwid === fit?.cwid
                        ? "border-[#2a2421] font-medium"
                        : "border-apollo-border-strong",
                    )}
                    data-testid={`orcid-confirmed-fit-${x.cwid}`}
                  >
                    {x.name} <span className={MONO}>{x.cwid}</span>
                  </button>
                ))}
              </div>
            ) : null}
            <div
              role="row"
              className={cn(
                fit
                  ? "grid grid-cols-[124px_minmax(0,1fr)_minmax(0,1fr)]"
                  : "grid grid-cols-[124px_minmax(0,1fr)]",
                "border-apollo-border border-t",
              )}
            >
              <span role="columnheader">
                <span className="sr-only">Fact</span>
              </span>
              <span role="columnheader" className={HEAD} data-testid="orcid-confirmed-onfile-for">
                <span className={EYEBROW}>On file for</span>
                <span className="text-[14px] font-medium">
                  {card.name}
                  {card.department ? (
                    <span className="text-muted-foreground font-normal"> · {card.department}</span>
                  ) : null}
                </span>
                <span className="flex flex-wrap items-center gap-2">
                  <EvidenceMeter band={scored.band} competitor={scored.competitor} />
                  <TierChip of={scored} />
                </span>
              </span>
              {fit ? (
                <span role="columnheader" className={HEAD} data-testid="orcid-confirmed-also-fits">
                  <span className={EYEBROW}>Also fits</span>
                  <span className="text-[14px] font-medium">
                    <button
                      type="button"
                      onClick={() => onOpenScholar(fit.cwid)}
                      className={cn(LINK, "text-left font-medium")}
                      aria-label={`Open ${fit.name} in To review`}
                      data-testid={`orcid-confirmed-open-${fit.cwid}`}
                    >
                      {fit.name}
                    </button>{" "}
                    <span className={cn(MONO, "font-normal")}>{fit.cwid}</span>
                    {fit.department ? (
                      <span className="text-muted-foreground font-normal"> · {fit.department}</span>
                    ) : null}
                  </span>
                  <span className="flex flex-wrap items-center gap-2">
                    <EvidenceMeter band={fit.row.band} competitor={fit.row.competitor} />
                    <TierChip of={fit.row} />
                  </span>
                </span>
              ) : null}
            </div>
            <Row
              label="CWID"
              testId="orcid-confirmed-row-cwid"
              ours={
                <CwidFact
                  cwid={card.cwid}
                  slug={card.slug}
                  total={card.reciterTotal}
                  pmBaseUrl={pmBaseUrl}
                  testId="orcid-confirmed-pubs-onfile"
                />
              }
              theirs={
                fit ? (
                  <CwidFact
                    cwid={fit.cwid}
                    slug={fit.slug}
                    total={fit.reciterTotal}
                    pmBaseUrl={pmBaseUrl}
                    testId="orcid-confirmed-pubs-fit"
                  />
                ) : undefined
              }
            />
            <Row
              label="Name"
              testId="orcid-confirmed-row-name"
              ours={<NameFact row={scored} fallback={f.name} />}
              theirs={fit ? <NameFact row={fit.row} fallback={f.name} /> : undefined}
            />
            <Row
              label="Institutions"
              testId="orcid-confirmed-row-institutions"
              ours={<InstitutionsFact row={scored} />}
              theirs={fit ? <InstitutionsFact row={fit.row} /> : undefined}
            />
            {titlesOf(scored) || (fit && titlesOf(fit.row)) ? (
              <Row
                label="Department and title"
                testId="orcid-confirmed-row-title"
                ours={<TitleFact row={scored} department={card.department} />}
                theirs={fit ? <TitleFact row={fit.row} department={fit.department} /> : undefined}
              />
            ) : null}
            {(
              [
                ["Education", "education"],
                ["Jobs", "employment"],
              ] as const
            ).map(([label, kind]) =>
              hasEntries(scored, kind) || (fit && hasEntries(fit.row, kind)) ? (
                <Row
                  key={kind}
                  label={label}
                  testId={`orcid-confirmed-row-${kind}`}
                  ours={<EntriesFact row={scored} kind={kind} />}
                  theirs={fit ? <EntriesFact row={fit.row} kind={kind} /> : undefined}
                />
              ) : null,
            )}
            <Row
              label="Shared works"
              testId="orcid-confirmed-row-shared"
              ours={shared(scored, "onfile", card.name)}
              theirs={fit ? shared(fit.row, "candidate", fit.name) : undefined}
            />
            <Row
              label="ReCiter rejected"
              testId="orcid-confirmed-row-rejected"
              ours={<RejectedFact row={scored} which="onfile" pm={pm} ctl={ctl} />}
              theirs={
                fit ? <RejectedFact row={fit.row} which="candidate" pm={fitPm} ctl={ctl} /> : undefined
              }
            />
            <Row
              label="iD on byline"
              testId="orcid-confirmed-row-byline"
              ours={<BylineFact row={scored} which="onfile" pm={pm} ctl={ctl} rpm={false} />}
              theirs={
                fit ? (
                  <BylineFact row={fit.row} which="candidate" pm={fitPm} ctl={ctl} rpm={false} />
                ) : undefined
              }
            />
            <Row
              label="iD on file"
              testId="orcid-confirmed-row-onfile"
              ours="This one"
              theirs={
                fit ? (
                  fit.onFile ? (
                    <span>
                      A different iD: <span className={MONO}>{fit.onFile}</span>
                    </span>
                  ) : (
                    <span className="text-muted-foreground">None</span>
                  )
                ) : undefined
              }
            />
          </div>

          {scored.competitor ? (
            <CompetitorCallout
              card={card}
              row={scored}
              onOpen={() => undefined}
              onShared={null}
              onOpenScholar={onLookupScholar}
            />
          ) : null}

          <section
            aria-label="Publications"
            className="border-apollo-border flex min-w-0 flex-col gap-2.5 rounded-[10px] border px-4 py-3.5"
            data-testid="orcid-compare-pubs"
          >
            <span className={EYEBROW}>Publications · how the ORCID record and ReCiter overlap</span>
            {works(scored, "onfile", fit ? <>On file for {card.name}</> : null, {
              cwid: card.cwid,
              total: card.reciterTotal,
            })}
            {fit ? (
              <div className="border-apollo-border flex min-w-0 flex-col gap-2.5 border-t pt-3">
                {works(fit.row, "candidate", <>Also fits {fit.name}</>, {
                  cwid: fit.cwid,
                  total: fit.reciterTotal,
                })}
              </div>
            ) : null}
          </section>
        </>
      ) : null}
    </div>
  );
}

/** The lock chip of the card's header: "On file" and the iD, which opens its
 *  ORCID record. */
export function OnFileChip({ orcid }: { orcid: string }) {
  return (
    <span
      className={cn(
        CHIP,
        "border-apollo-slate-tint-border bg-apollo-slate-tint text-apollo-slate flex items-center gap-1.5 border",
      )}
      data-testid="orcid-confirmed-chip"
    >
      <Lock className="size-3" aria-hidden />
      On file{" "}
      <a
        href={`${ORCID_URL_PREFIX}${orcid}`}
        target="_blank"
        rel="noreferrer"
        className={cn(MONO, "hover:underline")}
      >
        {orcid}
      </a>
    </span>
  );
}
