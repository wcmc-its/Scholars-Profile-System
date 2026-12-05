"use client";

/**
 * The ORCID queue's compare card (`ORCID_COMPARE_VIEW`): the scholar panel for
 * the common case, a scholar with exactly one open candidate iD and no iD on
 * file (`isOneCandidateCard`). Every other scholar keeps `ScholarDetail`.
 *
 * The decision bar sits under the scholar's name. Below it, what Scholars holds
 * about the person ("What we know") beside the candidate, as rows: Scored (the
 * facts the evidence rating reads), then Context (not scored; closed when the
 * match is Strong with no competitor), then Where it came from (closed). A row
 * is left out when neither side has a value; a missing fact is said in place.
 * Then the record's works on one bar, split by what ReCiter says about each;
 * the legend chips list the works, and rejected ones are always listed first.
 *
 * Nothing here is new data for the viewer: the candidate's facts are the ones
 * `ScholarDetail` shows, and `card.facts` is the scholar's own profile data.
 * C and X decide, as on `ScholarDetail`; J / K and Z are the page's.
 */
import { Check, ChevronRight, Minus } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import {
  CompetitorCallout,
  foundBy,
  groupInstitutions,
  nameVerdict,
  orcidDisplayName,
  TITLE_VERDICT,
  titleLine,
} from "@/components/edit/orcid-queue/candidate-row";
import { bylineContestText, pmActionOf, PubItem } from "@/components/edit/orcid-queue/publications";
import { RuledOut } from "@/components/edit/orcid-queue/scholar-detail";
import {
  CHIP,
  dateTime,
  type DecideOpts,
  EvidenceMeter,
  EYEBROW,
  fmt,
  isTypingTarget,
  Kbd,
  LINK,
  MONO,
  type Outcome,
  pairKey,
  plural,
  TierChip,
} from "@/components/edit/orcid-queue/shared";
import { PubJournal, PubTitle } from "@/components/publication/pub-html";
import { Button } from "@/components/ui/button";
import { ORCID_URL_PREFIX } from "@/lib/edit/orcid";
import {
  bylineBandPapers,
  isOrcidCandidateSource,
  ORCID_SOURCE_LABEL,
  pmCurateHref,
  workHref,
  type OrcidQueueCard,
  type OrcidQueueRow,
  type OrcidQueueWork,
  type OrcidSharedPaper,
} from "@/lib/edit/orcid-queue";
import { profilePath } from "@/lib/profile-url";
import { cn } from "@/lib/utils";

const COLS = "grid grid-cols-[124px_minmax(0,1fr)_minmax(0,1fr)]";
/** The same unit once a leading "Department of" (or Division, Section) is dropped. */
const unit = (v: string | null | undefined) =>
  (v ?? "")
    .trim()
    .toLowerCase()
    .replace(/^(the )?(department|dept\.?|division|section) of /, "");
const sameUnit = (a: string | null | undefined, b: string | null | undefined) =>
  unit(a) !== "" && unit(a) === unit(b);
const CELL = "border-apollo-border min-w-0 border-l px-3.5 py-[9px]";
const SUB = "text-muted-foreground text-[12.5px]";
/** A fact the weekly evidence run does not keep: never "the record has none". */
const NOT_STORED = "Not stored from the ORCID record";

/** The lists under the bar. `byline` has no segment: its papers are in the
 *  other lists too. */
type ListKey =
  "accepted" | "pending" | "rejected" | "not_retrieved" | "not_in_pubmed" | "other" | "byline";

type WorkGroup = {
  k: ListKey;
  label: string;
  /** The count, from the evidence run. */
  n: number;
  swatch: string;
  /** The works stored for it: all of them, or a capped sample. */
  works: Array<OrcidQueueWork | OrcidSharedPaper>;
};

/** The record's works by ReCiter status, strongest claim first. Without the
 *  run's status split (an earlier row, or ReCiter unread) the works that are
 *  not accepted are one group. Pure. */
function workGroups(r: OrcidQueueRow): { groups: WorkGroup[]; split: boolean } {
  const ws = r.detail?.workStatus;
  const split = !!ws && ws.reciterRead;
  const sample = (...st: Array<OrcidQueueWork["status"]>) =>
    r.newWorksSample.filter((w) => st.includes(w.status ?? null));
  const accepted: WorkGroup = {
    k: "accepted",
    label: "Accepted",
    n: r.shared,
    swatch: "bg-apollo-slate",
    works: r.detail?.shared ?? [],
  };
  if (!split)
    return {
      split,
      groups: [
        accepted,
        {
          k: "other",
          label: "Not accepted, status not read",
          n: r.newWorks,
          swatch: "bg-apollo-rail-border",
          works: r.newWorksSample,
        },
      ],
    };
  const rest = (ws.counts.no_ids ?? 0) + ws.unknown;
  return {
    split,
    groups: [
      accepted,
      {
        k: "pending",
        label: "Suggested, not reviewed",
        n: ws.counts.pending ?? 0,
        swatch: "bg-apollo-slate/45",
        works: sample("pending"),
      },
      {
        k: "rejected",
        label: "Rejected",
        n: ws.counts.rejected ?? 0,
        swatch: "bg-destructive",
        works: sample("rejected"),
      },
      {
        k: "not_retrieved",
        label: "Not retrieved, in PubMed",
        n: ws.counts.not_retrieved ?? 0,
        swatch: "bg-apollo-amber/60",
        works: sample("not_retrieved"),
      },
      {
        k: "not_in_pubmed",
        label: "Not in PubMed",
        n: ws.counts.not_in_pubmed ?? 0,
        swatch: "bg-apollo-rail-border",
        works: sample("not_in_pubmed"),
      },
      // Outside the five statuses: shown only when there are any.
      ...(rest > 0
        ? [
            {
              k: "other" as const,
              label: "No identifier, or status unknown",
              n: rest,
              swatch: "bg-apollo-surface-2 border-apollo-border-strong border",
              works: sample("no_ids", null),
            },
          ]
        : []),
    ],
  };
}

const pct = (n: number, of: number) => Math.min(100, Math.round((n / of) * 100));

/** A candidate-side fact: a tick when it supports the match, a dash when it
 *  does not, nothing when it is neither. */
function Fact({
  ok,
  children,
  sub,
}: {
  ok: boolean | null;
  children: React.ReactNode;
  sub?: React.ReactNode;
}) {
  return (
    <span className="flex items-start gap-1.5">
      {ok === null ? null : ok ? (
        <Check className="text-apollo-slate mt-[3px] size-3.5 shrink-0" aria-hidden />
      ) : (
        <Minus className="text-muted-foreground mt-[3px] size-3.5 shrink-0" aria-hidden />
      )}
      <span className="flex min-w-0 flex-col gap-px">
        <span className={ok === false ? "text-muted-foreground" : undefined}>{children}</span>
        {sub ? <span className={SUB}>{sub}</span> : null}
      </span>
    </span>
  );
}

function Row({
  label,
  ours,
  theirs,
  testId,
}: {
  label: string;
  ours: React.ReactNode;
  theirs: React.ReactNode;
  testId: string;
}) {
  return (
    <div role="row" className={cn(COLS, "border-apollo-border border-t")} data-testid={testId}>
      <span role="rowheader" className="text-muted-foreground px-3.5 py-[9px]">
        {label}
      </span>
      <span role="cell" className={cn(CELL, "bg-apollo-surface-2/50")}>
        {ours}
      </span>
      <span role="cell" className={CELL}>
        {theirs}
      </span>
    </div>
  );
}

/** A section of the compare that opens on demand. */
function Fold({
  title,
  note,
  open,
  onToggle,
  testId,
  children,
}: {
  title: string;
  note: string;
  open: boolean;
  onToggle: () => void;
  testId: string;
  children: React.ReactNode;
}) {
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="border-apollo-border-strong bg-apollo-surface-2 flex w-full items-center justify-between gap-3 border-t px-3.5 py-[7px] text-left"
        data-testid={testId}
      >
        <span className={cn(EYEBROW, "inline-flex items-center gap-2")}>
          <ChevronRight
            className={cn("size-3 transition-transform", open && "rotate-90")}
            aria-hidden
          />
          {title}
        </span>
        <span className={SUB}>{note}</span>
      </button>
      {open ? children : null}
    </>
  );
}

export function CompareCard({
  card,
  outcomes,
  canDecide,
  busy,
  pmBaseUrl,
  ithaca,
  hasNext,
  onDecide,
  onNext,
}: {
  card: OrcidQueueCard;
  outcomes: Record<string, Outcome>;
  canDecide: boolean;
  busy: boolean;
  pmBaseUrl: string | null;
  /** A Cornell Ithaca row: its iD is never sent to WCM Identity. */
  ithaca: boolean;
  hasNext: boolean;
  onDecide: (
    row: OrcidQueueRow,
    decision: "confirm" | "dismiss",
    opts?: DecideOpts,
  ) => Promise<boolean>;
  onNext: () => void;
}) {
  const r = card.candidates[0]!;
  const d = r.detail;
  const facts = card.facts;
  const outcome = outcomes[pairKey(r.cwid, r.orcid)];
  const strong = (r.band === "strong" || r.band === "email_verified") && !r.competitor;
  const [contextOpen, setContextOpen] = useState(!strong);
  const [originOpen, setOriginOpen] = useState(false);
  /** The list a legend chip (or a count in the compare) opened. */
  const [listed, setListed] = useState<ListKey | null>(null);
  /** A count in the compare opens its list and goes to it: the list is far
   *  below, so focus (and the scroll) moves there once it is on the page. */
  const [jump, setJump] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const list = (k: ListKey) => {
    setListed(k);
    setJump((n) => n + 1);
  };
  useEffect(() => {
    if (jump === 0) return;
    listRef.current?.focus({ preventScroll: true });
    listRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [jump]);
  /** Rejected works are always listed; any other list is open when chosen. */
  const opens = (k: ListKey) => {
    const open = listed === k || k === "rejected";
    return { "aria-expanded": open, "aria-controls": open ? listId(k) : undefined };
  };

  // C / X decide the one candidate: the same calls as the buttons.
  const live = canDecide && !busy && !outcome;
  const keys = useRef<{ c: () => void; x: () => void } | null>(null);
  keys.current = live
    ? { c: () => void onDecide(r, "confirm"), x: () => void onDecide(r, "dismiss") }
    : null;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const act = e.key === "c" || e.key === "x" ? keys.current?.[e.key] : undefined;
      if (isTypingTarget(e) || !act) return;
      e.preventDefault();
      act();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const pm = pmCurateHref(pmBaseUrl, card.cwid);
  const profile = card.slug ? profilePath(card.slug) : null;
  const name = orcidDisplayName(r);
  const verdict = nameVerdict(r);
  const home = ithaca ? "Cornell University, Ithaca" : "Weill Cornell Medicine";
  const institutions = groupInstitutions(d?.institutions ?? []);
  const { groups, split } = workGroups(r);
  const inBar = groups.reduce((n, g) => n + g.n, 0);
  const byline = d?.byline;
  const onByline = (byline?.total ?? 0) + (byline?.uncounted ?? 0);
  const contested = byline ? bylineContestText(byline) : "";
  const rpmRejected = d?.rpmRejected ?? 0;
  // Over the scholar's confirmed publications goes the confirmed part of the
  // shared papers, never the run's wider `shared`. Unknown: no ratio.
  const confirmed = facts?.sharedConfirmed ?? null;
  const ofTheirs = confirmed !== null && card.reciterTotal > 0 ? confirmed : null;
  const titles = d?.titles?.orcid.title || d?.titles?.orcid.department ? d.titles : null;
  const schooling = (d?.institutions ?? []).filter((p) => p.orcid.kind === "education");
  const sources = r.sources.filter(isOrcidCandidateSource);

  // A row is left out when neither side has a value.
  const context = [
    ...(card.title || card.department || titles
      ? [
          <Row
            key="title"
            label="Department and title"
            testId="orcid-compare-row-title"
            ours={
              <span className="flex flex-col gap-px">
                <span className={card.title ? undefined : "text-muted-foreground"}>
                  {card.title ?? "No title in WCM Identity"}
                </span>
                <span className={card.department ? SUB : "text-muted-foreground text-[12.5px]"}>
                  {card.department ?? "No department in WCM Identity"}
                </span>
              </span>
            }
            theirs={
              titles ? (
                <Fact
                  ok={titles.result !== null && r.nameAgrees ? true : null}
                  sub={
                    <>
                      {titles.orcid.organization ? `${titles.orcid.organization}. ` : ""}
                      {titles.result === null
                        ? sameUnit(titles.orcid.department, card.department)
                          ? "Same department. Not counted: the title does not match"
                          : "Title and department do not match ours"
                        : TITLE_VERDICT[titles.result]}
                      {titles.result !== null && !r.nameAgrees
                        ? ". Not counted: the names differ"
                        : ""}
                    </>
                  }
                >
                  {titleLine(titles.orcid)}
                </Fact>
              ) : (
                <span className="text-muted-foreground">{NOT_STORED}</span>
              )
            }
          />,
        ]
      : []),
    ...((facts?.degrees.length ?? 0) > 0 || schooling.length > 0
      ? [
          <Row
            key="degrees"
            label="Degrees"
            testId="orcid-compare-row-degrees"
            ours={
              facts && facts.degrees.length > 0 ? (
                <span className="flex flex-col gap-px">
                  {facts.degrees.map((e, i) => (
                    <span key={i}>
                      {e.degree}
                      {e.year ? `, ${e.year}` : ""}
                      <span className={SUB}> · {e.institution}</span>
                    </span>
                  ))}
                </span>
              ) : (
                <span className="text-muted-foreground">No degrees on file</span>
              )
            }
            theirs={
              schooling.length > 0 ? (
                <Fact
                  ok={null}
                  sub="Education on the record that matches ours. The degree is not stored."
                >
                  {groupInstitutions(schooling)
                    .map((g) => `${g.orcid}${g.years}`)
                    .join("; ")}
                </Fact>
              ) : (
                <span className="text-muted-foreground">{NOT_STORED}</span>
              )
            }
          />,
        ]
      : []),
    ...(facts?.pubYears
      ? [
          <Row
            key="years"
            label="Publishing years"
            testId="orcid-compare-row-years"
            ours={
              facts.pubYears[0] === facts.pubYears[1]
                ? facts.pubYears[0]
                : `${facts.pubYears[0]}–${facts.pubYears[1]}`
            }
            theirs={<span className="text-muted-foreground">{NOT_STORED}</span>}
          />,
        ]
      : []),
  ];

  return (
    <div
      className="flex flex-col gap-3.5 p-5 text-[13.5px]"
      data-testid={`orcid-queue-card-${card.cwid}`}
    >
      <div className="flex items-start justify-between gap-5">
        <div className="flex min-w-0 flex-col gap-[3px]">
          {card.department ? <span className={EYEBROW}>{card.department}</span> : null}
          <h2 className="m-0 text-[20px] leading-[1.3] font-semibold">{card.name}</h2>
          {card.title ? <span className="text-[14px] text-[#3a3532]">{card.title}</span> : null}
          <span className="text-muted-foreground flex flex-wrap items-baseline gap-x-2">
            <span>
              CWID <span className={cn(MONO, "text-foreground")}>{card.cwid}</span>
            </span>
            {profile ? (
              <>
                <span aria-hidden>·</span>
                <Link href={profile} prefetch={false} className={LINK} target="_blank">
                  View profile ↗
                </Link>
                <span aria-hidden>·</span>
                <Link
                  href={profile}
                  prefetch={false}
                  className={LINK}
                  target="_blank"
                  data-testid="orcid-compare-pubs-link"
                >
                  {plural(card.reciterTotal, "publication")}
                </Link>
              </>
            ) : null}
          </span>
        </div>
        <span
          className={cn(CHIP, "border-apollo-border bg-apollo-surface-2 border text-[#3a3532]")}
          data-testid="orcid-compare-case"
        >
          1 candidate · no iD on file
        </span>
      </div>

      {outcome ? (
        <div
          className="border-apollo-slate-tint-border bg-apollo-slate-tint flex flex-wrap items-center gap-3 rounded-[10px] border px-3 py-2.5"
          data-testid="orcid-queue-decision"
        >
          <span className="min-w-0 flex-1" data-testid="orcid-queue-resolved">
            {outcome === "confirmed" ? "Confirmed " : "Marked Not this person: "}
            <span className={MONO}>{r.orcid}</span>
            {outcome === "confirmed"
              ? ithaca
                ? ". Stays in Scholars."
                : ". Reaches WCM Identity overnight."
              : ". It won't be suggested again."}
          </span>
          {hasNext ? (
            <Button
              type="button"
              size="sm"
              onClick={onNext}
              className="bg-apollo-slate hover:bg-apollo-slate/90 text-[13px] text-white"
            >
              Next scholar
            </Button>
          ) : null}
        </div>
      ) : canDecide ? (
        <div
          className="border-apollo-border-strong bg-apollo-surface sticky top-[64px] z-10 flex flex-wrap items-center gap-2.5 rounded-[10px] border px-3 py-2.5 shadow-[0_1px_3px_rgba(42,36,33,0.06)]"
          data-testid="orcid-queue-decision-bar"
        >
          <span className="text-muted-foreground">
            Candidate{" "}
            <span className={cn(MONO, "text-foreground")} data-testid="orcid-queue-target">
              {r.orcid}
            </span>
          </span>
          <Button
            type="button"
            size="sm"
            disabled={busy}
            onClick={() => void onDecide(r, "confirm")}
            className="bg-apollo-maroon hover:bg-apollo-maroon-press text-[13px] text-white"
            data-testid="orcid-queue-confirm"
          >
            Confirm
            <Kbd tone="dark">C</Kbd>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void onDecide(r, "dismiss")}
            className="text-destructive hover:bg-apollo-red-tint hover:text-destructive border-apollo-red-tint-border text-[13px] font-normal"
            data-testid="orcid-queue-dismiss"
          >
            Not this person <Kbd>X</Kbd>
          </Button>
          <span className="flex-1" />
          <span className={SUB}>Moves to the next scholar · J / K to move · Z to undo</span>
        </div>
      ) : null}

      {r.competitor ? (
        <CompetitorCallout
          card={card}
          row={r}
          onOpen={() => {}}
          onShared={live ? (shared) => void onDecide(r, "dismiss", { shared }) : null}
        />
      ) : null}

      <div
        role="table"
        aria-label="The scholar and the candidate iD, side by side"
        className="border-apollo-border-strong overflow-clip rounded-[10px] border"
        data-testid="orcid-compare"
      >
        {/* Pinned under the decision bar, so the two sides stay named while scrolling. */}
        <div
          role="row"
          className={cn(
            COLS,
            "bg-apollo-surface-2 border-apollo-border-strong sticky top-[116px] z-[5] border-b",
          )}
        >
          <span role="columnheader">
            <span className="sr-only">Fact</span>
          </span>
          <span role="columnheader" className={cn(CELL, "flex flex-col gap-1.5 py-3")}>
            <span className={EYEBROW}>What we know · WCM Identity and ReCiter</span>
            <span className="text-[14px] font-medium">{card.name}</span>
            <span className={SUB}>The person the iD is checked against</span>
          </span>
          <span role="columnheader" className={cn(CELL, "flex flex-col gap-1.5 py-3")}>
            <span className={EYEBROW}>The candidate</span>
            <span className="text-[14px] font-medium">
              <span className={name.main ? undefined : "text-muted-foreground font-normal"}>
                {name.main ?? "Name not public"}
              </span>{" "}
              · <span className={cn(MONO, "font-normal")}>{r.orcid}</span>{" "}
              <a
                href={`${ORCID_URL_PREFIX}${r.orcid}`}
                target="_blank"
                rel="noreferrer"
                aria-label={`Open the ORCID record for ${r.orcid}`}
                className={LINK}
                data-testid="orcid-queue-record-link"
              >
                ↗
              </a>
            </span>
            <span className="flex flex-wrap items-center gap-2">
              <EvidenceMeter band={r.band} competitor={r.competitor} />
              <TierChip of={r} reason />
            </span>
          </span>
        </div>

        <div className="border-apollo-border-strong bg-apollo-surface-2 flex justify-between gap-3 border-t px-3.5 py-[7px]">
          <span className={EYEBROW}>Scored</span>
          <span className={SUB}>These decide the evidence rating</span>
        </div>
        <Row
          label="Name"
          testId="orcid-compare-row-name"
          ours={
            <span className="flex flex-col gap-px">
              <span>{card.scholarNames[0] ?? card.name}</span>
              {card.scholarNames.length > 1 ? (
                <span className={SUB}>Also: {card.scholarNames.slice(1).join("; ")}</span>
              ) : null}
            </span>
          }
          theirs={
            <Fact
              ok={r.nameAgrees}
              sub={
                <>
                  <span className={r.nameAgrees ? undefined : "text-apollo-amber"}>
                    {r.nameAgrees
                      ? `${verdict.charAt(0).toUpperCase()}${verdict.slice(1)}`
                      : `Differs: ${verdict}`}
                  </span>
                  {name.aka.length > 0 ? ` · Also known as ${name.aka.join("; ")}` : ""}
                </>
              }
            >
              <span className="text-foreground">{name.main ?? "Name not public"}</span>
            </Fact>
          }
        />
        <Row
          label="Institutions"
          testId="orcid-compare-row-institutions"
          ours={
            <span className="flex flex-col gap-px">
              <span>
                {home}
                {facts?.since ? `, ${facts.since}–` : ""}
              </span>
              {facts && !facts.since ? (
                <span className={SUB}>No start date in WCM Identity</span>
              ) : null}
              {facts && facts.earlier.length > 0 ? (
                <span className={SUB}>Before: {facts.earlier.join("; ")}</span>
              ) : null}
            </span>
          }
          theirs={
            institutions.length > 0 || d?.institutionEmail ? (
              <span className="flex flex-col gap-1">
                {institutions.map((g, i) => (
                  <Fact key={i} ok sub={`Matches ${g.ours.join(", ")}`}>
                    {g.orcid}
                    {g.years ? `,${g.years}` : ""}
                  </Fact>
                ))}
                {d?.institutionEmail ? (
                  <Fact ok>A Cornell email on the record: {d.institutionEmail}</Fact>
                ) : null}
              </span>
            ) : r.instMatch || r.historyMatch ? (
              <Fact ok>A matching institution on the record</Fact>
            ) : (
              <Fact ok={false}>No matching institution on the record</Fact>
            )
          }
        />
        <Row
          label="Works"
          testId="orcid-compare-row-works"
          ours={
            card.reciterTotal === 0 ? (
              <span className="text-muted-foreground">No confirmed publications in Scholars</span>
            ) : (pm ?? profile) ? (
              <a
                href={(pm ?? profile)!}
                target="_blank"
                rel="noreferrer"
                className={LINK}
                data-testid="orcid-compare-accepted-link"
              >
                {fmt(card.reciterTotal)} accepted in ReCiter
              </a>
            ) : (
              `${fmt(card.reciterTotal)} accepted in ReCiter`
            )
          }
          theirs={
            r.worksTotal === 0 ? (
              <span className="text-muted-foreground" data-testid="orcid-queue-no-works">
                No works on the ORCID record
              </span>
            ) : (
              <span className="flex flex-col gap-[5px] tabular-nums">
                <SplitBar groups={groups} className="h-2" />
                <span>
                  <button
                    type="button"
                    onClick={() => list("accepted")}
                    {...opens("accepted")}
                    className={cn(LINK, "font-semibold")}
                    data-testid="orcid-compare-shared"
                  >
                    {fmt(r.shared)}
                  </button>{" "}
                  of {fmt(r.worksTotal)} accepted in ReCiter
                </span>
                {groups.some((g) => g.k !== "accepted" && g.n > 0) ? (
                  <span className="flex flex-wrap gap-x-1.5 text-[12.5px] text-[#3a3532]">
                    {groups
                      .filter((g) => g.k !== "accepted" && g.n > 0)
                      .map((g, i) => (
                        <span key={g.k}>
                          {i > 0 ? "· " : ""}
                          <button
                            type="button"
                            onClick={() => list(g.k)}
                            className={LINK}
                            {...opens(g.k)}
                          >
                            {fmt(g.n)} {g.label.charAt(0).toLowerCase()}
                            {g.label.slice(1)}
                          </button>
                        </span>
                      ))}
                  </span>
                ) : null}
                <span className={SUB} data-testid="orcid-compare-shares">
                  {pct(r.shared, r.worksTotal)}% of the record is theirs
                  {ofTheirs !== null
                    ? ` · ${pct(ofTheirs, card.reciterTotal)}% of their papers are on it`
                    : ""}
                </span>
                {confirmed !== null && confirmed < r.shared ? (
                  <span className={SUB} data-testid="orcid-compare-shared-wider">
                    Accepted here includes papers Scholars does not hold as confirmed yet.
                  </span>
                ) : null}
              </span>
            )
          }
        />
        <Row
          label="iD on byline"
          testId="orcid-compare-row-byline"
          ours={<span className="text-muted-foreground">Not applicable</span>}
          theirs={
            <span className="flex flex-col gap-1">
              {!byline ? (
                <span className="text-muted-foreground">Not checked on the last run</span>
              ) : onByline === 0 ? (
                <Fact ok={false}>No accepted paper prints this iD</Fact>
              ) : (
                <Fact
                  ok={bylineBandPapers(byline) > 0}
                  sub={
                    <>
                      {contested ? (
                        <span
                          className="text-apollo-amber"
                          data-testid="orcid-queue-byline-caveats"
                        >
                          {contested} The byline papers don&rsquo;t raise the match strength.
                        </span>
                      ) : null}
                      {(byline.uncounted ?? 0) > 0
                        ? ` ${fmt(byline.uncounted!)} only in Crossref, not counted.`
                        : ""}
                    </>
                  }
                >
                  <button
                    type="button"
                    onClick={() => list("byline")}
                    {...opens("byline")}
                    className={LINK}
                    data-testid="orcid-compare-byline"
                  >
                    {fmt(onByline)} accepted {onByline === 1 ? "paper" : "papers"}
                  </button>
                </Fact>
              )}
              {rpmRejected > 0 ? (
                <span
                  className="text-apollo-amber text-[12.5px]"
                  data-testid="orcid-queue-rpm-rejected"
                >
                  ReCiter rejected{" "}
                  {pm ? (
                    <a
                      href={pm}
                      target="_blank"
                      rel="noreferrer"
                      className="font-semibold underline"
                    >
                      {fmt(rpmRejected)}
                    </a>
                  ) : (
                    fmt(rpmRejected)
                  )}{" "}
                  {rpmRejected === 1 ? "paper that carries" : "papers that carry"} this iD for this
                  person
                </span>
              ) : null}
            </span>
          }
        />
        {r.emailVerified ? (
          <Row
            label="Email"
            testId="orcid-compare-row-email"
            ours={d?.email ?? <span className="text-muted-foreground">Their address on file</span>}
            theirs={<Fact ok>Listed on the record, verified by ORCID</Fact>}
          />
        ) : null}

        {context.length > 0 ? (
          <Fold
            title="Context"
            note={`${plural(context.length, "field")}, not scored${
              strong && !contextOpen
                ? ". Closed because the match is Strong with no competitor"
                : ""
            }`}
            open={contextOpen}
            onToggle={() => setContextOpen(!contextOpen)}
            testId="orcid-compare-context"
          >
            {context}
          </Fold>
        ) : null}
        <Fold
          title="Where it came from"
          note="Found by and history"
          open={originOpen}
          onToggle={() => setOriginOpen(!originOpen)}
          testId="orcid-compare-origin"
        >
          <div
            className="border-apollo-border flex flex-col gap-2.5 border-t px-3.5 py-3"
            data-testid="orcid-compare-origin-body"
          >
            <span>
              <span className="text-muted-foreground">Found by </span>
              {sources.length > 0
                ? sources.map((s) => ORCID_SOURCE_LABEL[s]).join(", ")
                : foundBy(r)}
              {r.sourceNote ? `. The iD is printed ${r.sourceNote}` : ""}
            </span>
            {d?.nameOnly ? (
              <span className="text-apollo-amber" data-testid="orcid-queue-name-only">
                Found by name search only
              </span>
            ) : null}
            {facts?.firstQueuedAt || facts?.scoredAt ? (
              <span className={SUB}>
                {[
                  facts.firstQueuedAt
                    ? `In the queue since ${dateTime(facts.firstQueuedAt)}`
                    : null,
                  facts.scoredAt ? `Evidence last scored ${dateTime(facts.scoredAt)}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            ) : null}
            {card.ruledOut.length > 0 ? (
              <RuledOut card={card} />
            ) : (
              <span className={SUB}>No iD has been ruled out for this scholar.</span>
            )}
          </div>
        </Fold>
      </div>

      <section
        aria-label="Publications"
        className="border-apollo-border flex min-w-0 flex-col gap-2.5 rounded-[10px] border px-4 py-3.5"
        data-testid="orcid-compare-pubs"
      >
        <span className={EYEBROW}>Publications · how the ORCID record and ReCiter overlap</span>
        {r.worksTotal === 0 ? (
          <span className="text-muted-foreground">No works on the ORCID record.</span>
        ) : (
          <>
            <span className="text-[#3a3532]">
              The record&rsquo;s <b className="font-semibold">{fmt(r.worksTotal)}</b> works, by what
              ReCiter says about each
            </span>
            <SplitBar groups={groups} className="h-3" />
            <div className="flex flex-wrap gap-1.5">
              {groups.map((g) => (
                <button
                  key={g.k}
                  type="button"
                  aria-pressed={listed === g.k}
                  onClick={() => setListed(listed === g.k ? null : g.k)}
                  className={cn(
                    "bg-apollo-surface inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12.5px]",
                    listed === g.k ? "border-[#2a2421] font-medium" : "border-apollo-border-strong",
                  )}
                  data-testid={`orcid-compare-chip-${g.k}`}
                >
                  <span className={cn("size-[9px] rounded-[2px]", g.swatch)} aria-hidden />
                  {g.label}
                  <span className="text-muted-foreground tabular-nums">{fmt(g.n)}</span>
                </button>
              ))}
            </div>
            {!split ? (
              <span className={SUB} data-testid="orcid-compare-no-split">
                ReCiter&rsquo;s status for the works that are not accepted was not read on the last
                run, so they are not split.
              </span>
            ) : null}
            {inBar < r.worksTotal ? (
              <span className={SUB}>
                {plural(r.worksTotal - inBar, "more work")} on the record{" "}
                {r.worksTotal - inBar === 1 ? "repeats" : "repeat"} a paper already counted.
              </span>
            ) : null}
          </>
        )}
        <span className={SUB} data-testid="orcid-compare-pubs-note">
          {ofTheirs !== null
            ? `${fmt(ofTheirs)} of their ${fmt(card.reciterTotal)} confirmed publications are on the record. `
            : ""}
          {r.worksTotal > 0 ? "Click a count to list those works." : ""}
        </span>
        {/* Rejected works are always listed, first. */}
        {groups
          .filter((g) => g.k === "rejected" && g.n > 0)
          .map((g) => (
            <WorkList
              key="rejected"
              group={g}
              cwid={card.cwid}
              pmBaseUrl={pmBaseUrl}
              byline={byline}
              focusRef={listed === "rejected" ? listRef : undefined}
            />
          ))}
        {listed === "byline" && byline ? (
          <WorkList
            group={{
              k: "byline",
              label: "iD on byline",
              n: onByline,
              swatch: "",
              works: byline.papers,
            }}
            cwid={card.cwid}
            pmBaseUrl={pmBaseUrl}
            byline={byline}
            focusRef={listRef}
          />
        ) : null}
        {groups
          .filter((g) => g.k === listed && g.k !== "rejected")
          .map((g) => (
            <WorkList
              key={g.k}
              group={g}
              cwid={card.cwid}
              pmBaseUrl={pmBaseUrl}
              byline={byline}
              focusRef={listRef}
            />
          ))}
      </section>
    </div>
  );
}

function SplitBar({ groups, className }: { groups: WorkGroup[]; className?: string }) {
  return (
    <span className={cn("flex gap-[2px] overflow-hidden rounded-[3px]", className)} aria-hidden>
      {groups.map((g) =>
        g.n > 0 ? (
          <span key={g.k} className={cn("min-w-1", g.swatch)} style={{ flex: `${g.n} 1 0` }} />
        ) : null,
      )}
    </span>
  );
}

const listId = (k: ListKey) => `orcid-compare-list-${k}`;

const HEADING: Record<ListKey, string> = {
  accepted: "Accepted in ReCiter",
  pending: "Suggested by ReCiter, not reviewed",
  rejected: "Rejected in ReCiter",
  not_retrieved: "Not retrieved by ReCiter, in PubMed",
  not_in_pubmed: "Not in PubMed",
  other: "No identifier, or status unknown",
  byline: "iD on byline",
};

/** One status's works. The count is the evidence run's; the works are what it
 *  stored (the shared papers up to its cap, the newest few of the rest), so a
 *  short list says how many it shows. The rejected list always carries a link
 *  to Publication Manager, where every rejected paper is, listed here or not. */
function WorkList({
  group: g,
  cwid,
  pmBaseUrl,
  byline,
  focusRef,
}: {
  group: WorkGroup;
  cwid: string;
  pmBaseUrl: string | null;
  byline: { papers: Array<{ pmid: string }> } | undefined;
  /** Set on the list a count in the compare opened: it takes focus. */
  focusRef?: React.Ref<HTMLDivElement>;
}) {
  const curate = g.k === "rejected" ? pmCurateHref(pmBaseUrl, cwid) : null;
  const printed = new Set(byline?.papers.map((p) => p.pmid));
  const pmOf = (w: OrcidQueueWork) => {
    if (w.status === "rejected") {
      const href = pmCurateHref(pmBaseUrl, cwid);
      return href ? { href, label: "Re-review in Publication Manager ↗" } : null;
    }
    if (w.status === "not_retrieved" && w.pmid) {
      const href = pmCurateHref(pmBaseUrl, cwid, { pmid: w.pmid });
      return href ? { href, label: "Add in Publication Manager" } : null;
    }
    return pmActionOf(w, cwid, pmBaseUrl);
  };
  return (
    <div
      ref={focusRef}
      id={listId(g.k)}
      role="group"
      aria-label={`${HEADING[g.k]}, ${fmt(g.n)}`}
      tabIndex={-1}
      className="outline-none focus-visible:ring-2 focus-visible:ring-[#2a2421]/30"
      data-testid={listId(g.k)}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 pt-1.5">
        <span className={EYEBROW}>
          {HEADING[g.k]} · {fmt(g.n)}
        </span>
        {curate ? (
          <a
            href={curate}
            target="_blank"
            rel="noreferrer"
            className={cn(LINK, "text-[12.5px]")}
            data-testid="orcid-compare-rejected-pm"
          >
            Re-review {g.n === 1 ? "it" : `all ${fmt(g.n)}`} in Publication Manager ↗
          </a>
        ) : null}
      </div>
      <ul className="m-0 mt-1 flex list-none flex-col p-0">
        {g.works.map((w, i) => {
          const tag =
            g.k !== "byline" && w.pmid && printed.has(w.pmid) ? (
              <span
                className={cn(
                  CHIP,
                  "border-apollo-amber-tint-border bg-apollo-amber-tint text-apollo-amber ml-1.5 border",
                )}
              >
                iD on byline
              </span>
            ) : null;
          return (
            <PubItem
              key={i}
              title={
                <>
                  {w.title ? (
                    <PubTitle value={w.title} />
                  ) : w.pmid ? (
                    `PMID ${w.pmid}`
                  ) : (
                    "Untitled work"
                  )}
                  {tag}
                </>
              }
              year={w.year}
              meta={
                "journal" in w ? (
                  w.journal ? (
                    <PubJournal as="span" value={w.journal} />
                  ) : null
                ) : (
                  w.source
                )
              }
              ids={{ doi: w.doi, pmid: w.pmid }}
              href={workHref(w)}
              status={null}
              pm={"journal" in w ? null : pmOf(w)}
            />
          );
        })}
      </ul>
      {g.works.length < g.n ? (
        <span className={SUB} data-testid={`orcid-compare-list-${g.k}-short`}>
          {g.works.length === 0
            ? `None of the ${fmt(g.n)} can be listed here`
            : `Showing ${fmt(g.works.length)} of ${fmt(g.n)}`}
          {g.k === "accepted" || g.k === "byline"
            ? ": the weekly evidence run stores a capped list."
            : ": the weekly evidence run stores only the record's newest few works that are not accepted."}
          {curate ? " Publication Manager lists every rejected paper." : ""}
        </span>
      ) : null}
    </div>
  );
}
