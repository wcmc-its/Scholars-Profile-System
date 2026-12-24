"use client";

/**
 * The ORCID queue's compare card (`ORCID_COMPARE_VIEW`): the scholar panel for
 * every scholar with an iD to decide (`isCompareCard`): one candidate or
 * several, with or without a different iD on file. A scholar whose iD was
 * confirmed automatically from a verified email, or with nothing left open,
 * keeps `ScholarDetail`.
 *
 * One candidate and nothing on file: the decision bar sits under the scholar's
 * name. Otherwise a candidate table comes first (iD, evidence, name on the
 * record, shared works; Moderate or better, the rest behind "Show N weaker"),
 * one row tagged Comparing and every other with Compare and Not this person,
 * and the decision bar sits under the table and acts on the compared candidate.
 *
 * Below, what Scholars holds about the person ("What we know"), then the iD on
 * file when there is one, then the compared candidate, as rows: Scored (the
 * facts the evidence rating reads), then Context (not scored; closed only when
 * a lone candidate is Strong with no competitor), then Where it came from
 * (closed). A row is left out when no column has a value; a missing fact is
 * said in place. The on-file column reads the iD's own stored evidence
 * (`card.onFileRow`) and says so when the weekly run has not scored it.
 * Then one works bar per iD shown, split by what ReCiter says about each work;
 * the legend chips list the works, and rejected ones are always listed first.
 *
 * Nothing here is new data for the viewer: the facts are the ones
 * `ScholarDetail` and the On file tab show, and `card.facts` is the scholar's
 * own profile data. Every write is the one `ScholarDetail` makes. C and X
 * decide the compared candidate, N is None of these; J / K and Z are the page's.
 */
import { Check, ChevronRight, Minus } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import {
  COMPETITOR_RULES,
  CompetitorCallout,
  foundBy,
  groupInstitutions,
  nameVerdict,
  orcidDisplayName,
  TITLE_VERDICT,
  titleLine,
  years,
} from "@/components/edit/orcid-queue/candidate-row";
import { bylineContestText, pmActionOf, PubItem } from "@/components/edit/orcid-queue/publications";
import { onFileProvenance, RuledOut } from "@/components/edit/orcid-queue/scholar-detail";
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
  openRows,
  type Outcome,
  pairKey,
  plural,
  FirstLookNote,
  TierChip,
} from "@/components/edit/orcid-queue/shared";
import { PubJournal, PubTitle } from "@/components/publication/pub-html";
import { Button } from "@/components/ui/button";
import { ORCID_URL_PREFIX } from "@/lib/edit/orcid";
import {
  bylineBandPapers,
  competitorRules,
  isOrcidCandidateSource,
  ORCID_DISMISS_OTHERS_MAX,
  ORCID_SOURCE_LABEL,
  evidenceSources,
  pmCurateHref,
  tierLabel,
  workHref,
  type OrcidCompareIdFacts,
  type OrcidQueueCard,
  type OrcidQueueRow,
  type OrcidQueueWork,
  type OrcidRecordAffiliation,
  type OrcidDegreePair,
  type OrcidSharedPaper,
  replaceLockedLine,
} from "@/lib/edit/orcid-queue";
import { givenNameClash } from "@/lib/names/given-name-clash";
import { profilePath } from "@/lib/profile-url";
import { cn } from "@/lib/utils";

const COLS = "grid grid-cols-[124px_minmax(0,1fr)_minmax(0,1fr)]";
/** With the iD on file between What we know and the candidate. */
const COLS_HELD = "grid grid-cols-[108px_repeat(3,minmax(0,1fr))]";
/** One side only (the On file tab's table, with no other scholar). */
const COLS_ONE = "grid grid-cols-[124px_minmax(0,1fr)]";
/** The candidate table: iD, evidence, name on the record, shared works, the
 *  row's actions. Every column shrinks and wraps, so no row needs a scrollbar. */
const CANDS =
  "grid grid-cols-[minmax(0,1.25fr)_minmax(0,0.9fr)_minmax(0,1.25fr)_minmax(0,0.8fr)_minmax(0,1.1fr)] items-start gap-x-3 px-3.5";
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
/** The iD on file has no evidence row: the weekly run has not scored it. */
const NOT_SCORED = <span className="text-muted-foreground">Not scored yet</span>;

/** Whose works a list or a count belongs to: the compared candidate's, or the
 *  iD on file's. */
export type Which = "candidate" | "onfile";
const sfx = (w: Which) => (w === "onfile" ? "-onfile" : "");

/** The lists under the bar. `byline` has no segment: its papers are in the
 *  other lists too. */
export type ListKey =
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
export function workGroups(r: OrcidQueueRow): { groups: WorkGroup[]; split: boolean } {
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
export function Fact({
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

export function Row({
  label,
  ours,
  held,
  theirs,
  testId,
}: {
  label: string;
  ours: React.ReactNode;
  /** The iD on file's cell; undefined = no iD on file, so no column. */
  held?: React.ReactNode;
  /** undefined = one side only (the On file tab, with no other scholar). */
  theirs?: React.ReactNode;
  testId: string;
}) {
  return (
    <div
      role="row"
      className={cn(
        theirs === undefined ? COLS_ONE : held === undefined ? COLS : COLS_HELD,
        "border-apollo-border border-t",
      )}
      data-testid={testId}
    >
      <span role="rowheader" className="text-muted-foreground px-3.5 py-[9px]">
        {label}
      </span>
      <span role="cell" className={cn(CELL, "bg-apollo-surface-2/50")}>
        {ours}
      </span>
      {held === undefined ? null : (
        <span role="cell" className={CELL}>
          {held}
        </span>
      )}
      {theirs === undefined ? null : (
        <span role="cell" className={CELL}>
          {theirs}
        </span>
      )}
    </div>
  );
}

/** The name on an iD's record and whether it agrees with the scholar's.
 *  `fallback`: the name ORCID gave when the card loaded, for a row whose
 *  evidence stores none. */
export function NameFact({ row: x, fallback }: { row: OrcidQueueRow; fallback?: string | null }) {
  const n = orcidDisplayName(x);
  const main = n.main ?? fallback;
  const verdict = nameVerdict(x);
  return (
    <Fact
      ok={x.nameAgrees}
      sub={
        <>
          <span className={x.nameAgrees ? undefined : "text-apollo-amber"}>
            {x.nameAgrees
              ? `${verdict.charAt(0).toUpperCase()}${verdict.slice(1)}`
              : `Differs: ${verdict}`}
          </span>
          {x.detail?.netidFits ? ` · The NetID fits the name on ORCID` : ""}
          {n.aka.length > 0 ? ` · Also known as ${n.aka.join("; ")}` : ""}
        </>
      }
    >
      <span className="text-foreground">{main ?? "Name not public"}</span>
    </Fact>
  );
}

const ownDegree = ({ ours }: OrcidDegreePair) =>
  [ours.degree, ours.institution, ours.year].filter(Boolean).join(", ");

/** The organizations on an iD's record that match WCM, Cornell or the scholar's
 *  own history, a degree or (Cornell Ithaca) a department that is ours, and a public
 *  Cornell address. */
export function InstitutionsFact({ row: x }: { row: OrcidQueueRow }) {
  const institutions = groupInstitutions(x.detail?.institutions ?? []);
  return institutions.length > 0 || x.detail?.institutionEmail ? (
    <span className="flex flex-col gap-1">
      {institutions.map((g, i) => (
        <Fact key={i} ok sub={`Matches ${g.ours.join(", ")}`}>
          {g.orcid}
          {g.years ? `,${g.years}` : ""}
        </Fact>
      ))}
      {x.detail?.degrees?.match ? (
        <Fact ok>Same school, degree and year as ours: {ownDegree(x.detail.degrees.match)}</Fact>
      ) : null}
      {x.detail?.unitMatch && x.detail.unitEntry ? (
        <Fact ok sub={`On ORCID: ${x.detail.unitEntry.department}`}>
          Same department as ours: {x.detail.unitMatch}
        </Fact>
      ) : null}
      {x.detail?.institutionEmail ? (
        <Fact ok>A Cornell email on the record: {x.detail.institutionEmail}</Fact>
      ) : null}
    </span>
  ) : x.instMatch || x.historyMatch ? (
    <Fact ok>A matching institution on the record</Fact>
  ) : (
    <Fact ok={false}>No matching institution on the record</Fact>
  );
}

/** Entries listed before "Show N more". */
const ENTRIES_SHOWN = 6;

/** Does either side's record have an entry of this kind to list? */
export const hasEntries = (x: OrcidQueueRow, kind: OrcidRecordAffiliation["kind"]) =>
  !!x.detail?.affiliations?.entries.some((e) => e.kind === kind);

/** Every education or job entry on an iD's public record: a tick on one whose
 *  institution matched ours, and who added it when the record's holder did not. */
export function EntriesFact({
  row: x,
  kind,
}: {
  row: OrcidQueueRow;
  kind: OrcidRecordAffiliation["kind"];
}) {
  const all = x.detail?.affiliations;
  if (!all) return <span className="text-muted-foreground">{NOT_STORED}</span>;
  const entries = all.entries.filter((e) => e.kind === kind);
  if (entries.length === 0)
    return <span className="text-muted-foreground">None public on the ORCID record</span>;
  const item = (e: OrcidRecordAffiliation, i: number) => {
    const what = [e.title, e.department].filter(Boolean).join(", ");
    const where = `${e.name ?? "No institution given"}${years(e.start, e.end)}`;
    const matched = x.detail!.institutions.some(
      (p) =>
        p.orcid.kind === kind &&
        p.orcid.name === e.name &&
        p.orcid.start === e.start &&
        p.orcid.end === e.end,
    );
    const is = (p: OrcidDegreePair | undefined) =>
      kind === "education" &&
      p?.orcid.name === e.name?.trim() &&
      p?.orcid.title === e.title &&
      p?.orcid.end === e.end;
    const notes = [
      is(x.detail!.degrees?.match) ? "Same school, degree and year as ours" : null,
      is(x.detail!.degrees?.conflict)
        ? `Ours: ${ownDegree(x.detail!.degrees!.conflict!)}`
        : null,
      e.added ? `Added by ${e.added.by}${e.added.on ? ` on ${e.added.on}` : ""}` : null,
    ].filter(Boolean);
    return (
      <Fact
        key={i}
        ok={matched || null}
        sub={notes.length > 0 ? notes.join(". ") : undefined}
      >
        {what || where}
        {what ? <span className={SUB}> · {where}</span> : null}
      </Fact>
    );
  };
  const rest = entries.slice(ENTRIES_SHOWN);
  // Education is stored first: what the cap drops is jobs.
  const beyond = kind === "employment" ? all.total - all.entries.length : 0;
  return (
    <span className="flex flex-col gap-1">
      {entries.slice(0, ENTRIES_SHOWN).map(item)}
      {rest.length > 0 ? (
        <details>
          <summary className={cn(LINK, "cursor-pointer")}>Show {fmt(rest.length)} more</summary>
          <span className="mt-1 flex flex-col gap-1">{rest.map(item)}</span>
        </details>
      ) : null}
      {beyond > 0 ? (
        <span className={SUB}>The record has {fmt(beyond)} more jobs, not stored</span>
      ) : null}
    </span>
  );
}

/** The stored Cornell title and department of a record; null when it has neither. */
export const titlesOf = (x: OrcidQueueRow) =>
  x.detail?.titles?.orcid.title || x.detail?.titles?.orcid.department ? x.detail.titles : null;

/** The title and department on the record's Cornell entry and whether they match
 *  the scholar's. `department`: the scholar's own. */
export function TitleFact({ row: x, department }: { row: OrcidQueueRow; department: string | null }) {
  const titles = titlesOf(x);
  const entry = x.detail?.unitEntry;
  // Cornell Ithaca: the record's wording can differ from ours, so ours is named.
  const verdict = () => {
    const other = titles?.orcid.title ? ", different title" : "";
    const theirs = titles?.orcid.department;
    if (sameUnit(theirs, department)) return `Same department${other}`;
    if (sameUnit(theirs, x.detail?.unitMatch)) return `Same ${entry ? "department" : "division"}${other}`;
    if (entry?.kind === "employment" && entry.department === theirs)
      return `Same department as ours: ${x.detail!.unitMatch}${other}`;
    return entry
      ? "Not our title or department on this entry; another Cornell entry names our department"
      : "Title and department do not match ours";
  };
  return titles ? (
    <Fact
      ok={titles.result !== null && x.nameAgrees ? true : null}
      sub={
        <>
          {titles.orcid.organization ? `${titles.orcid.organization}. ` : ""}
          {titles.result === null ? verdict() : TITLE_VERDICT[titles.result]}
          {titles.result !== null && !x.nameAgrees ? ". Not counted: the names differ" : ""}
        </>
      }
    >
      {titleLine(titles.orcid)}
    </Fact>
  ) : (
    <span className="text-muted-foreground">{NOT_STORED}</span>
  );
}

/** "4 of 19" over a bar: the record's works a scholar shares. `onOpen`: the
 *  count opens the works it counts. */
export function SharedOf({
  row: x,
  onOpen,
  openLabel,
}: {
  row: Pick<OrcidQueueRow, "shared" | "worksTotal">;
  onOpen?: (() => void) | null;
  openLabel?: string;
}) {
  return x.worksTotal === 0 ? (
    <span className="text-muted-foreground">No works on the record</span>
  ) : (
    <>
      <span>
        {x.shared > 0 && onOpen ? (
          // The count opens the works it counts, in the compare.
          <button
            type="button"
            onClick={onOpen}
            aria-label={openLabel}
            className={cn(LINK, "font-semibold")}
          >
            {fmt(x.shared)}
          </button>
        ) : (
          <span className="font-semibold">{fmt(x.shared)}</span>
        )}{" "}
        of {fmt(x.worksTotal)}
      </span>
      <span className="bg-apollo-rail-border block h-1.5 overflow-hidden rounded-[2px]" aria-hidden>
        <span
          className="bg-apollo-slate block h-full"
          style={{ width: `${pct(x.shared, x.worksTotal)}%` }}
        />
      </span>
    </>
  );
}

/** What a count needs to open the list it counts, far below it. */
export type ListControl = {
  list: (k: ListKey, w: Which) => void;
  opens: (k: ListKey, w: Which) => { "aria-expanded": boolean; "aria-controls"?: string };
};

/** "ReCiter rejected N papers that carry this iD for this person", the count
 *  a link to Publication Manager, where they are. Nothing when there are none. */
export function RpmRejected({ row: x, which: w, pm }: { row: OrcidQueueRow; which: Which; pm: string | null }) {
  const rpmRejected = x.detail?.rpmRejected ?? 0;
  return rpmRejected > 0 ? (
    <span
      className="text-apollo-amber text-[12.5px]"
      data-testid={`orcid-queue-rpm-rejected${sfx(w)}`}
    >
      ReCiter rejected{" "}
      {pm ? (
        <a href={pm} target="_blank" rel="noreferrer" className="font-semibold underline">
          {fmt(rpmRejected)}
        </a>
      ) : (
        fmt(rpmRejected)
      )}{" "}
      {rpmRejected === 1 ? "paper that carries" : "papers that carry"} this iD for this person
    </span>
  ) : null;
}

/** The accepted papers that print the iD by the scholar's name. `rpm`: the
 *  rejected papers that carry it are said underneath. */
export function BylineFact({
  row: x,
  which: w,
  pm,
  ctl,
  rpm = true,
}: {
  row: OrcidQueueRow;
  which: Which;
  /** The scholar's page in Publication Manager; null = no link. */
  pm: string | null;
  ctl: ListControl;
  rpm?: boolean;
}) {
  const byline = x.detail?.byline;
  const onByline = (byline?.total ?? 0) + (byline?.uncounted ?? 0);
  const contest = byline ? bylineContestText(byline) : "";
  return (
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
              {contest ? (
                <span
                  className="text-apollo-amber"
                  data-testid={`orcid-queue-byline-caveats${sfx(w)}`}
                >
                  {contest} The byline papers don&rsquo;t raise the match strength.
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
            onClick={() => ctl.list("byline", w)}
            {...ctl.opens("byline", w)}
            className={LINK}
            data-testid={`orcid-compare-byline${sfx(w)}`}
          >
            {fmt(onByline)} accepted {onByline === 1 ? "paper" : "papers"}
          </button>
        </Fact>
      )}
      {rpm ? <RpmRejected row={x} which={w} pm={pm} /> : null}
    </span>
  );
}

/** One iD's works: the bar by ReCiter status, its legend chips, and the lists
 *  they open. Rejected works are always listed, first. */
export function WorksBlock({
  row: x,
  which: w,
  heading,
  cwid,
  pmBaseUrl,
  ofTheirs,
  reciterTotal,
  listed,
  onListed,
  listRef,
}: {
  row: OrcidQueueRow;
  which: Which;
  /** Whose works these are, when more than one iD or person is on the card. */
  heading: React.ReactNode;
  /** The scholar the works are checked against. */
  cwid: string;
  pmBaseUrl: string | null;
  /** How many of the scholar's confirmed publications are on the record; null
   *  = not known, so not said. */
  ofTheirs: number | null;
  reciterTotal: number;
  /** The list open in this block; null = none (rejected is always open). */
  listed: ListKey | null;
  onListed: (k: ListKey | null) => void;
  /** Takes focus when a count elsewhere on the card opened the list. */
  listRef: React.Ref<HTMLDivElement>;
}) {
  const { groups, split } = workGroups(x);
  const inBar = groups.reduce((n, g) => n + g.n, 0);
  const byline = x.detail?.byline;
  const onByline = (byline?.total ?? 0) + (byline?.uncounted ?? 0);
  const isListed = (k: ListKey) => listed === k;
  const workList = (g: WorkGroup) => (
    <WorkList
      key={g.k}
      id={listId(g.k, w)}
      onFile={w === "onfile"}
      group={g}
      cwid={cwid}
      pmBaseUrl={pmBaseUrl}
      byline={byline}
      focusRef={isListed(g.k) ? listRef : undefined}
    />
  );
  return (
    <div className="flex min-w-0 flex-col gap-2.5" data-testid={`orcid-compare-works-${w}`}>
      {heading ? <span className="font-medium">{heading}</span> : null}
      {x.worksTotal === 0 ? (
        <span className="text-muted-foreground">No works on the ORCID record.</span>
      ) : (
        <>
          <span className="text-[#3a3532]">
            The record&rsquo;s <b className="font-semibold">{fmt(x.worksTotal)}</b> works, by what
            ReCiter says about each
          </span>
          <SplitBar groups={groups} className="h-3" />
          <div className="flex flex-wrap gap-1.5">
            {groups.map((g) => (
              <button
                key={g.k}
                type="button"
                aria-pressed={isListed(g.k)}
                onClick={() => onListed(isListed(g.k) ? null : g.k)}
                className={cn(
                  "bg-apollo-surface inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12.5px]",
                  isListed(g.k) ? "border-[#2a2421] font-medium" : "border-apollo-border-strong",
                )}
                data-testid={`orcid-compare-chip-${g.k}${sfx(w)}`}
              >
                <span className={cn("size-[9px] rounded-[2px]", g.swatch)} aria-hidden />
                {g.label}
                <span className="text-muted-foreground tabular-nums">{fmt(g.n)}</span>
              </button>
            ))}
          </div>
          {!split ? (
            <span className={SUB} data-testid={`orcid-compare-no-split${sfx(w)}`}>
              ReCiter&rsquo;s status for the works that are not accepted was not read on the last
              run, so they are not split.
            </span>
          ) : null}
          {inBar < x.worksTotal ? (
            <span className={SUB}>
              {plural(x.worksTotal - inBar, "more work")} on the record{" "}
              {x.worksTotal - inBar === 1 ? "repeats" : "repeat"} a paper already counted.
            </span>
          ) : null}
        </>
      )}
      <span className={SUB} data-testid={`orcid-compare-pubs-note${sfx(w)}`}>
        {ofTheirs !== null
          ? `${fmt(ofTheirs)} of their ${fmt(reciterTotal)} confirmed publications are on the record. `
          : ""}
        {x.worksTotal > 0 ? "Click a count to list those works." : ""}
      </span>
      {/* Rejected works are always listed, first. */}
      {groups.filter((g) => g.k === "rejected" && g.n > 0).map(workList)}
      {isListed("byline") && byline
        ? workList({
            k: "byline",
            label: "iD on byline",
            n: onByline,
            swatch: "",
            works: byline.papers,
          })
        : null}
      {groups.filter((g) => isListed(g.k) && g.k !== "rejected").map(workList)}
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
  retiredPairs,
  canDecide,
  busy,
  pmBaseUrl,
  ithaca,
  hasNext,
  onDecide,
  onNext,
  onOpenScholar,
  onIdentity,
}: {
  /** Open another scholar the card names (a competitor), in this page. */
  onOpenScholar?: (cwid: string) => void;
  /** `ORCID_IDENTITY_DRAWER`: toggle the identity drawer; absent = no button. */
  onIdentity?: () => void;
  card: OrcidQueueCard;
  outcomes: Record<string, Outcome>;
  /** The pairs a confirm on this page retired as the scholar's duplicate records. */
  retiredPairs: ReadonlySet<string>;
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
  const rows = card.candidates;
  const held = card.onFile;
  /** One candidate and nothing on file: no candidate table. As loaded, so a
   *  decision on the page never changes the layout. */
  const single = rows.length === 1 && !held;
  /** The iD on file as the weekly run scored it; absent = not scored. */
  const heldRow = held && card.onFileRow?.orcid === held.orcid ? card.onFileRow : undefined;
  const facts = card.facts;
  const outcomeOf = (x: OrcidQueueRow) => outcomes[pairKey(x.cwid, x.orcid)];
  const open = openRows(card, outcomes);
  const confirmedRow = rows.find((x) => outcomeOf(x) === "confirmed");
  const decided = !!confirmedRow || open.length === 0;
  const [comparedId, setComparedId] = useState(rows[0]!.orcid);
  /** The candidate in the compare, and the one C and X act on: the row chosen
   *  while it is open, else the best open one. */
  const r =
    open.find((o) => o.orcid === comparedId) ??
    confirmedRow ??
    open[0] ??
    rows.find((x) => x.orcid === comparedId) ??
    rows[0]!;
  const d = r.detail;
  const best = rows[0]!;
  const strong = (best.band === "strong" || best.band === "email_verified") && !best.competitor;
  /** More than one iD is in play for the scholar. */
  const contested = rows.length > 1 || !!held;
  const [contextOpen, setContextOpen] = useState(
    contested || !strong || !!best.detail?.degrees?.conflict || !!best.detail?.earlyWorks,
  );
  const [originOpen, setOriginOpen] = useState(false);
  const [showWeak, setShowWeak] = useState(false);
  const [alsoReject, setAlsoReject] = useState(true);
  /** The other candidates are the scholar's own duplicate records. */
  const [retire, setRetire] = useState(false);
  /** The list a legend chip (or a count in the compare) opened, and whose. */
  const [listed, setListed] = useState<{ k: ListKey; w: Which } | null>(null);
  /** A count in the compare opens its list and goes to it: the list is far
   *  below, so focus (and the scroll) moves there once it is on the page. */
  const [jump, setJump] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const list = (k: ListKey, w: Which = "candidate") => {
    setListed({ k, w });
    setJump((n) => n + 1);
  };
  useEffect(() => {
    if (jump === 0) return;
    listRef.current?.focus({ preventScroll: true });
    listRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [jump]);
  const isListed = (k: ListKey, w: Which) => listed?.k === k && listed.w === w;
  /** Rejected works are always listed; any other list is open when chosen. */
  const opens = (k: ListKey, w: Which = "candidate") => {
    const isOpen = isListed(k, w) || k === "rejected";
    return { "aria-expanded": isOpen, "aria-controls": isOpen ? listId(k, w) : undefined };
  };
  /** Another candidate into the compare; its lists start closed. */
  const compareRow = (orcid: string) => {
    setComparedId(orcid);
    setListed((l) => (l?.w === "candidate" ? null : l));
  };

  // C / X decide the compared candidate, N rules out every open one: the same
  // calls as the buttons.
  const live = canDecide && !busy && !decided;
  const others = open.filter((o) => o.orcid !== r.orcid);
  /** One decision takes at most this many other iDs; it is never split. */
  const tooMany = others.length > ORCID_DISMISS_OTHERS_MAX;
  const rejectOthers = alsoReject && !tooMany;
  /** Replace is refused for this iD on file (step 6): say why, no Confirm. */
  const locked = r.state === "conflict" ? replaceLockedLine(card.onFile) : null;
  /** The first name on the record is another name than the scholar's. Quiet when the
   *  record carries their verified email or the NetID fits it: that settles who it is. */
  const clash =
    d && !d.names.givenAgrees && !d.email && !d.netidFits
      ? givenNameClash(card.scholarNames, d.names.orcid.given)
      : null;
  /** A doctorate on the record that is not the scholar's: another school, other years. */
  const degreeClash = (!d?.email && d?.degrees?.conflict) || null;
  /** The record's works start long before the scholar's degrees. */
  const early = (!d?.email && d?.earlyWorks) || null;
  const warned = !!clash || !!degreeClash || !!early;
  /** The pair whose warning was raised by a first Confirm. */
  const [askedFor, setAskedFor] = useState<string | null>(null);
  const asking = warned && askedFor === pairKey(r.cwid, r.orcid);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const confirm = (sure = false) => {
    if (locked) return;
    if (warned && !(asking && sure)) {
      setAskedFor(pairKey(r.cwid, r.orcid));
      confirmRef.current?.focus();
      return;
    }
    void onDecide(r, "confirm", {
      others: rejectOthers ? others : [],
      retire: rejectOthers && retire,
    });
  };
  const dismiss = () => void onDecide(r, "dismiss");
  const none =
    open.length > 1
      ? () => void onDecide(open[0]!, "dismiss", { others: open.slice(1), noneOfThese: true })
      : null;
  const keys = useRef<{ c: () => void; x: () => void; n: (() => void) | null } | null>(null);
  // C raises the warning but never answers it: only the button does.
  keys.current = live ? { c: () => confirm(), x: dismiss, n: none } : null;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const act =
        e.key === "c" || e.key === "x" || e.key === "n" ? keys.current?.[e.key] : undefined;
      if (isTypingTarget(e) || !act) return;
      e.preventDefault();
      act();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // The compare's column names pin under the decision bar, whose height varies
  // with the buttons it holds and how they wrap.
  const showBar = canDecide && !decided;
  const barRef = useRef<HTMLDivElement>(null);
  const [barHeight, setBarHeight] = useState(52);
  useEffect(() => {
    const el = barRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setBarHeight(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [showBar]);

  const pm = pmCurateHref(pmBaseUrl, card.cwid);
  const profile = card.slug ? profilePath(card.slug) : null;
  const home = ithaca ? "Cornell University, Ithaca" : "Weill Cornell Medicine";
  const name = orcidDisplayName(r);
  const heldName = (heldRow ? orcidDisplayName(heldRow).main : null) ?? held?.name ?? null;
  const sources = r.sources.filter(isOrcidCandidateSource);
  const schoolingOf = (x: OrcidQueueRow) =>
    (x.detail?.institutions ?? []).filter((p) => p.orcid.kind === "education");
  // Over the scholar's confirmed publications goes the confirmed part of the
  // shared papers, never the run's wider `shared`. Unknown: no ratio.
  const sharesOf = (x: OrcidQueueRow) => {
    const confirmed = facts?.ids[x.orcid]?.sharedConfirmed ?? null;
    return { confirmed, ofTheirs: confirmed !== null && card.reciterTotal > 0 ? confirmed : null };
  };
  /** The on-file column's cell: the same cell as the candidate's, from the on-file
   *  iD's own evidence. No column without an iD on file; said in place when the
   *  iD has not been scored. */
  const heldCell = (cell: (x: OrcidQueueRow) => React.ReactNode) =>
    held ? (heldRow ? cell(heldRow) : NOT_SCORED) : undefined;

  const nameCell = (x: OrcidQueueRow, fallback?: string | null) => (
    <NameFact row={x} fallback={fallback} />
  );
  const worksCell = (x: OrcidQueueRow, w: Which) => {
    const { groups } = workGroups(x);
    const { confirmed, ofTheirs } = sharesOf(x);
    return x.worksTotal === 0 ? (
      <span className="text-muted-foreground" data-testid={`orcid-queue-no-works${sfx(w)}`}>
        No works on the ORCID record
      </span>
    ) : (
      <span className="flex flex-col gap-[5px] tabular-nums">
        <SplitBar groups={groups} className="h-2" />
        <span>
          <button
            type="button"
            onClick={() => list("accepted", w)}
            {...opens("accepted", w)}
            className={cn(LINK, "font-semibold")}
            data-testid={`orcid-compare-shared${sfx(w)}`}
          >
            {fmt(x.shared)}
          </button>{" "}
          of {fmt(x.worksTotal)} accepted in ReCiter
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
                    onClick={() => list(g.k, w)}
                    className={LINK}
                    {...opens(g.k, w)}
                  >
                    {fmt(g.n)} {g.label.charAt(0).toLowerCase()}
                    {g.label.slice(1)}
                  </button>
                </span>
              ))}
          </span>
        ) : null}
        <span className={SUB} data-testid={`orcid-compare-shares${sfx(w)}`}>
          {pct(x.shared, x.worksTotal)}% of the record is theirs
          {ofTheirs !== null
            ? ` · ${pct(ofTheirs, card.reciterTotal)}% of their papers are on it`
            : ""}
        </span>
        {confirmed !== null && confirmed < x.shared ? (
          <span className={SUB} data-testid={`orcid-compare-shared-wider${sfx(w)}`}>
            Accepted here includes papers Scholars does not hold as confirmed yet.
          </span>
        ) : null}
      </span>
    );
  };
  const ctl: ListControl = { list, opens };
  const bylineCell = (x: OrcidQueueRow, w: Which) => (
    <BylineFact row={x} which={w} pm={pm} ctl={ctl} />
  );
  const emailCell = (x: OrcidQueueRow) =>
    x.emailVerified ? (
      <Fact ok>Listed on the record, verified by ORCID</Fact>
    ) : (
      <Fact ok={false}>Not listed on the record as verified</Fact>
    );
  const degreesCell = (x: OrcidQueueRow) => {
    if (x.detail?.affiliations) return <EntriesFact row={x} kind="education" />;
    // ponytail: rows scored before `affiliations` was stored; delete once a weekly run has replaced them.
    const schooling = schoolingOf(x);
    return schooling.length > 0 ? (
      <Fact ok={null} sub="Education on the record that matches ours. The degree is not stored.">
        {groupInstitutions(schooling)
          .map((g) => `${g.orcid}${g.years}`)
          .join("; ")}
      </Fact>
    ) : (
      <span className="text-muted-foreground">{NOT_STORED}</span>
    );
  };
  const notStored = <span className="text-muted-foreground">{NOT_STORED}</span>;
  const shown = heldRow ? [r, heldRow] : [r];
  const email = shown.find((x) => x.emailVerified);

  // A row is left out when no column has a value.
  const context = [
    ...(card.title || card.department || shown.some(titlesOf)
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
            held={heldCell((x) => <TitleFact row={x} department={card.department} />)}
            theirs={<TitleFact row={r} department={card.department} />}
          />,
        ]
      : []),
    ...((facts?.degrees.length ?? 0) > 0 ||
    shown.some((x) => schoolingOf(x).length > 0 || hasEntries(x, "education"))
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
            held={heldCell(degreesCell)}
            theirs={degreesCell(r)}
          />,
        ]
      : []),
    ...(shown.some((x) => hasEntries(x, "employment"))
      ? [
          <Row
            key="jobs"
            label="Jobs"
            testId="orcid-compare-row-jobs"
            ours={
              <span className="flex flex-col gap-px">
                <span className={card.title ? undefined : "text-muted-foreground"}>
                  {card.title ?? "No title in WCM Identity"}
                </span>
                <span className={SUB}>
                  {home}
                  {facts?.since ? `, ${facts.since}–` : ""}
                </span>
              </span>
            }
            held={heldCell((x) => <EntriesFact row={x} kind="employment" />)}
            theirs={<EntriesFact row={r} kind="employment" />}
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
            held={heldCell(() => notStored)}
            theirs={notStored}
          />,
        ]
      : []),
  ];

  // The candidate table lists Moderate or better; the rest wait behind "Show N
  // weaker". With nothing at Moderate or better, every candidate is listed.
  const foldable = rows.some((x) => x.band !== "weak") && rows.some((x) => x.band === "weak");
  const folded = rows.filter(
    (x) => foldable && !showWeak && x.band === "weak" && x.orcid !== r.orcid,
  );
  const foldedKinds = ["Thin", "Conflicting"]
    .map((label) => [label, folded.filter((x) => tierLabel(x, true) === label).length] as const)
    .filter(([, n]) => n > 0)
    .map(([label, n]) => `${fmt(n)} ${label}`)
    .join(", ");
  const isRetired = (x: OrcidQueueRow) =>
    !!confirmedRow && outcomeOf(x) === "dismissed" && retiredPairs.has(pairKey(x.cwid, x.orcid));
  const retired = rows.filter(isRetired).length;
  const rejected = rows.filter((x) => outcomeOf(x) === "dismissed").length - retired;

  /** One iD's works: the bar, its legend chips, and the lists they open. */
  const pubs = (x: OrcidQueueRow, w: Which) => (
    <WorksBlock
      row={x}
      which={w}
      heading={
        single ? null : (
          <>
            {w === "onfile" ? "On file" : "Compared candidate"} ·{" "}
            <span className={cn(MONO, "font-normal")}>{x.orcid}</span>
          </>
        )
      }
      cwid={card.cwid}
      pmBaseUrl={pmBaseUrl}
      ofTheirs={sharesOf(x).ofTheirs}
      reciterTotal={card.reciterTotal}
      listed={listed?.w === w ? listed.k : null}
      onListed={(k) => setListed(k ? { k, w } : null)}
      listRef={listRef}
    />
  );

  return (
    <div
      className="flex flex-col gap-3.5 p-5 text-[13.5px]"
      data-testid={`orcid-queue-card-${card.cwid}`}
    >
      <div className="flex items-start justify-between gap-5">
        <div className="flex min-w-0 flex-col gap-[3px]">
          {card.department ? <span className={EYEBROW}>{card.department}</span> : null}
          <div className="flex items-center gap-2.5">
            <h2 className="m-0 text-[20px] leading-[1.3] font-semibold">{card.name}</h2>
            {onIdentity ? (
              <button
                type="button"
                onClick={onIdentity}
                className="border-apollo-border-strong bg-apollo-surface rounded-md border px-2 py-0.5 text-[12.5px] font-medium"
                data-testid="orcid-identity-toggle"
              >
                Identity <Kbd>I</Kbd>
              </button>
            ) : null}
          </div>
          {card.title ? <span className="text-[14px] text-[#3a3532]">{card.title}</span> : null}
          <span className="text-muted-foreground flex flex-wrap items-baseline gap-x-2">
            <span>
              CWID <span className={cn(MONO, "text-foreground")}>{card.cwid}</span>
              {card.netid && (
                <>
                  {" · "}NetID <span className={cn(MONO, "text-foreground")}>{card.netid}</span>
                </>
              )}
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
          {plural(rows.length, "candidate")} · {held ? "different iD on file" : "no iD on file"}
        </span>
      </div>

      {single ? null : (
        <div
          role="table"
          aria-label="Candidate iDs"
          className="border-apollo-border-strong overflow-clip rounded-[10px] border"
          data-testid="orcid-compare-candidates"
        >
          <div role="row" className={cn(CANDS, EYEBROW, "bg-apollo-surface-2 py-2 text-[11px]")}>
            <span role="columnheader">Candidate iD</span>
            <span role="columnheader">Evidence</span>
            <span role="columnheader">Name on ORCID</span>
            <span role="columnheader">Shared works</span>
            <span role="columnheader">
              <span className="sr-only">Compare or reject</span>
            </span>
          </div>
          {rows.map((x, i) => {
            if (folded.includes(x)) return null;
            const o = outcomeOf(x);
            const comparing = x.orcid === r.orcid;
            const n = orcidDisplayName(x);
            const rules = competitorRules(x);
            return (
              <div
                key={x.orcid}
                role="row"
                aria-current={comparing ? "true" : undefined}
                className={cn(
                  CANDS,
                  "border-apollo-border border-t py-2.5",
                  comparing && "bg-apollo-slate-tint shadow-[inset_3px_0_0_var(--apollo-slate)]",
                  o && "opacity-60",
                )}
                data-testid={`orcid-compare-candidate-${x.orcid}`}
              >
                <span role="cell" className="flex min-w-0 flex-col gap-0.5">
                  <span>
                    <span className={cn(MONO, o === "dismissed" && "line-through")}>{x.orcid}</span>{" "}
                    <a
                      href={`${ORCID_URL_PREFIX}${x.orcid}`}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`Open the ORCID record for ${x.orcid}`}
                      className={LINK}
                    >
                      ↗
                    </a>
                  </span>
                  {i === 0 && rows.length > 1 ? <span className={SUB}>Best match</span> : null}
                  {x.competitor ? (
                    <span className="text-apollo-amber text-[12.5px]">
                      Competitor
                      {rules.length > 0
                        ? `: ${rules
                            .map((rule) => COMPETITOR_RULES[rule].title)
                            .map((t) => `${t.charAt(0).toLowerCase()}${t.slice(1)}`)
                            .join("; ")}`
                        : ""}
                    </span>
                  ) : null}
                </span>
                <span role="cell" className="flex min-w-0 flex-wrap items-center gap-2">
                  <EvidenceMeter band={x.band} competitor={x.competitor} />
                  <TierChip of={x} />
                </span>
                <span role="cell" className="flex min-w-0 flex-col gap-px">
                  <span className={n.main ? undefined : "text-muted-foreground"}>
                    {n.main ?? "Name not public"}
                  </span>
                  <span className={x.nameAgrees ? SUB : "text-apollo-amber text-[12.5px]"}>
                    {x.nameAgrees ? "Agrees" : "Differs"}: {nameVerdict(x)}
                  </span>
                </span>
                <span role="cell" className="flex min-w-0 flex-col gap-1 tabular-nums">
                  <SharedOf
                    row={x}
                    onOpen={
                      o
                        ? null
                        : () => {
                            compareRow(x.orcid);
                            list("accepted");
                          }
                    }
                    openLabel={`${fmt(x.shared)} shared: compare ${x.orcid} and list them`}
                  />
                </span>
                <span
                  role="cell"
                  className="flex min-w-0 flex-wrap items-center justify-end gap-1.5"
                >
                  {o ? (
                    <span className="text-muted-foreground">
                      {o === "confirmed"
                        ? x.state === "conflict"
                          ? "Replaced the iD on file"
                          : "Confirmed"
                        : isRetired(x)
                          ? "Retired: duplicate record"
                          : "Not this person"}
                    </span>
                  ) : comparing ? (
                    <span
                      className={cn(CHIP, "border-apollo-slate bg-apollo-slate border text-white")}
                      data-testid="orcid-compare-comparing"
                    >
                      Comparing
                    </span>
                  ) : (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => compareRow(x.orcid)}
                        className="text-[13px] font-normal"
                        data-testid={`orcid-compare-switch-${x.orcid}`}
                      >
                        Compare
                      </Button>
                      {canDecide && !confirmedRow ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={() => void onDecide(x, "dismiss")}
                          className="text-destructive hover:bg-apollo-red-tint hover:text-destructive border-apollo-red-tint-border text-[13px] font-normal"
                          data-testid={`orcid-compare-reject-${x.orcid}`}
                        >
                          Not this person
                        </Button>
                      ) : null}
                    </>
                  )}
                </span>
              </div>
            );
          })}
          {foldable ? (
            <button
              type="button"
              aria-expanded={showWeak}
              onClick={() => setShowWeak(!showWeak)}
              className={cn(
                LINK,
                "border-apollo-border w-full border-t px-3.5 py-2 text-left text-[13px]",
                // Every weaker row is already listed and the fold is closed: nothing to show.
                !showWeak && folded.length === 0 && "hidden",
              )}
              data-testid="orcid-compare-weaker"
            >
              {showWeak
                ? "Hide the weaker candidates"
                : `Show ${fmt(folded.length)} weaker: ${foldedKinds}`}
            </button>
          ) : null}
        </div>
      )}

      {decided ? (
        <div
          className="border-apollo-slate-tint-border bg-apollo-slate-tint flex flex-wrap items-center gap-3 rounded-[10px] border px-3 py-2.5"
          data-testid="orcid-queue-decision"
        >
          <span className="min-w-0 flex-1" data-testid="orcid-queue-resolved">
            {confirmedRow ? (
              <>
                {confirmedRow.state === "conflict" ? "Replaced with " : "Confirmed "}
                <span className={MONO}>{confirmedRow.orcid}</span>
                {ithaca ? ". Stays in Scholars." : ". Reaches WCM Identity overnight."}
                {retired > 0
                  ? ` ${plural(retired, "other candidate")} retired as ${retired === 1 ? "a duplicate record" : "duplicate records"} of this scholar.`
                  : ""}
                {rejected > 0
                  ? ` ${plural(rejected, "other candidate")} marked Not this person.`
                  : ""}
              </>
            ) : rows.length === 1 ? (
              <>
                Marked Not this person: <span className={MONO}>{r.orcid}</span>. It won&rsquo;t be
                suggested again.
              </>
            ) : (
              `All ${fmt(rows.length)} candidate iDs marked Not this person. They won't be suggested again.`
            )}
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
          ref={barRef}
          className="border-apollo-border-strong bg-apollo-surface sticky top-[64px] z-10 flex flex-wrap items-center gap-2.5 rounded-[10px] border px-3 py-2.5 shadow-[0_1px_3px_rgba(42,36,33,0.06)]"
          data-testid="orcid-queue-decision-bar"
        >
          <span className="text-muted-foreground">
            Candidate{" "}
            <span className={cn(MONO, "text-foreground")} data-testid="orcid-queue-target">
              {r.orcid}
            </span>
          </span>
          {locked ? (
            <span className="text-muted-foreground" data-testid="orcid-queue-replace-locked">
              {locked}
            </span>
          ) : (
            <Button
              ref={confirmRef}
              type="button"
              size="sm"
              disabled={busy}
              // The second click of a double click does not answer the warning.
              onClick={(e) => confirm(e.detail < 2)}
              aria-describedby={warned ? "orcid-queue-name-clash" : undefined}
              className="bg-apollo-maroon hover:bg-apollo-maroon-press text-[13px] text-white"
              data-testid="orcid-queue-confirm"
            >
              {r.state === "conflict"
                ? asking
                  ? "Replace anyway"
                  : "Replace with this iD"
                : asking
                  ? "Confirm anyway"
                  : "Confirm"}
              {asking ? null : <Kbd tone="dark">C</Kbd>}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={dismiss}
            className="text-destructive hover:bg-apollo-red-tint hover:text-destructive border-apollo-red-tint-border text-[13px] font-normal"
            data-testid="orcid-queue-dismiss"
          >
            Not this person <Kbd>X</Kbd>
          </Button>
          <span className="flex-1" />
          {none ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={none}
              className="text-[13px]"
              data-testid="orcid-queue-none"
            >
              None of these <Kbd>N</Kbd>
            </Button>
          ) : null}
          {warned ? (
            <span
              id="orcid-queue-name-clash"
              role="status"
              className="text-apollo-amber basis-full"
              data-testid="orcid-queue-name-clash"
            >
              {[
                clash
                  ? `The first name differs: ${clash.theirs} on ORCID, ${clash.ours} here.`
                  : null,
                degreeClash
                  ? `The degree differs: ${[degreeClash.orcid.title, degreeClash.orcid.name, degreeClash.orcid.end].filter(Boolean).join(", ")} on ORCID; ${ownDegree(degreeClash)} here.`
                  : null,
                early
                  ? `The dates look early: works on ORCID from ${early.year}, ${early.before === "doctorate" ? "more than 10 years before the doctorate" : "more than 5 years before the first degree"} here.`
                  : null,
              ]
                .filter(Boolean)
                .join(" ")}
              {asking
                ? ` If this is still the same person, choose ${r.state === "conflict" ? "Replace" : "Confirm"} anyway.`
                : ""}
            </span>
          ) : null}
          {/* Line two: what happens to the other candidates, then the key hint. */}
          {single ? null : <span className="h-0 basis-full" />}
          {others.length > 0 ? (
            <label className="text-muted-foreground flex items-center gap-2 text-[13px]">
              <input
                type="checkbox"
                checked={alsoReject && !tooMany}
                disabled={tooMany}
                onChange={(e) => setAlsoReject(e.target.checked)}
                className="accent-apollo-slate size-4"
                data-testid="orcid-queue-also-dismiss"
              />
              Reject the other{" "}
              {others.length === 1 ? "candidate" : `${fmt(others.length)} candidates`}
              {tooMany ? (
                ` (more than ${ORCID_DISMISS_OTHERS_MAX} cannot be rejected in one step: use Not this person on each)`
              ) : (
                // The existing choice: the others are someone else's, or the
                // scholar's own duplicate records.
                <select
                  value={retire ? "retire" : "not_me"}
                  onChange={(e) => setRetire(e.target.value === "retire")}
                  disabled={!alsoReject}
                  className="border-apollo-border rounded border bg-transparent px-1 py-0.5 text-[13px]"
                  data-testid="orcid-queue-others-as"
                  aria-label={`Reject the other ${others.length === 1 ? "candidate" : "candidates"} as`}
                >
                  <option value="not_me">as not this person</option>
                  <option value="retire">as duplicate records of this scholar</option>
                </select>
              )}
            </label>
          ) : null}
          {single ? (
            <span className={SUB}>Moves to the next scholar · J / K to move · Z to undo</span>
          ) : (
            <span className={cn(SUB, "ml-auto")} data-testid="orcid-compare-bar-hint">
              C and X act on the candidate being compared · J / K to move · Z to undo
              {r.state === "conflict"
                ? ". A replace, and any rejections made with it, cannot be undone with Z."
                : ""}
            </span>
          )}
        </div>
      ) : null}

      {r.competitor ? (
        <CompetitorCallout
          card={card}
          row={r}
          onOpen={compareRow}
          openLabel="Compare"
          onOpenScholar={onOpenScholar}
          onShared={live ? (shared) => void onDecide(r, "dismiss", { shared }) : null}
        />
      ) : null}

      <div
        role="table"
        aria-label={
          held
            ? "The scholar, the iD on file and the candidate iD, side by side"
            : "The scholar and the candidate iD, side by side"
        }
        className="border-apollo-border-strong overflow-clip rounded-[10px] border"
        data-testid="orcid-compare"
      >
        {/* Pinned under the decision bar, so the sides stay named while scrolling. */}
        <div
          role="row"
          className={cn(
            held ? COLS_HELD : COLS,
            "bg-apollo-surface-2 border-apollo-border-strong sticky z-[5] border-b",
          )}
          style={{ top: showBar ? 64 + barHeight : 64 }}
        >
          <span role="columnheader">
            <span className="sr-only">Fact</span>
          </span>
          <span role="columnheader" className={cn(CELL, "flex flex-col gap-1.5 py-3")}>
            <span className={EYEBROW}>What we know · WCM Identity and ReCiter</span>
            <span className="text-[14px] font-medium">{card.name}</span>
            <span className={SUB}>
              The person {contested ? "every iD" : "the iD"} is checked against
            </span>
          </span>
          {held ? (
            <span
              role="columnheader"
              className={cn(CELL, "flex flex-col gap-1.5 py-3")}
              data-testid="orcid-compare-onfile-head"
            >
              <span className={EYEBROW}>On file</span>
              <span className="text-[14px] font-medium">
                <span className={heldName ? undefined : "text-muted-foreground font-normal"}>
                  {heldName ?? "Name not public"}
                </span>{" "}
                · <span className={cn(MONO, "font-normal whitespace-nowrap")}>{held.orcid}</span>{" "}
                <a
                  href={`${ORCID_URL_PREFIX}${held.orcid}`}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`Open the ORCID record for ${held.orcid}`}
                  className={LINK}
                >
                  ↗
                </a>
              </span>
              {heldRow ? (
                <span className="flex flex-wrap items-center gap-2">
                  <EvidenceMeter band={heldRow.band} competitor={heldRow.competitor} />
                  <TierChip of={heldRow} reason />
                </span>
              ) : (
                <span className={SUB}>Not scored yet by the weekly evidence run</span>
              )}
              {/* Always in view: a replace takes this iD off file. */}
              <span className={SUB} data-testid="orcid-compare-onfile-how">
                {onFileProvenance(held)}
              </span>
            </span>
          ) : null}
          <span role="columnheader" className={cn(CELL, "flex flex-col gap-1.5 py-3")}>
            <span className={EYEBROW}>
              {single
                ? "The candidate"
                : `Comparing · candidate ${rows.indexOf(r) + 1} of ${rows.length}`}
            </span>
            <span className="text-[14px] font-medium">
              <span className={name.main ? undefined : "text-muted-foreground font-normal"}>
                {name.main ?? "Name not public"}
              </span>{" "}
              · <span className={cn(MONO, "font-normal whitespace-nowrap")}>{r.orcid}</span>{" "}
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
              <FirstLookNote of={r} className="w-full" />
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
          held={
            held && !heldRow ? (
              // Not scored: the name ORCID gave when the card loaded, and no verdict.
              <Fact ok={null} sub="Not scored yet">
                <span className={held.name ? "text-foreground" : "text-muted-foreground"}>
                  {held.name ?? "Name not public"}
                </span>
              </Fact>
            ) : (
              heldCell((x) => nameCell(x, held?.name))
            )
          }
          theirs={nameCell(r)}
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
          held={heldCell((x) => <InstitutionsFact row={x} />)}
          theirs={<InstitutionsFact row={r} />}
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
          held={heldCell((x) => worksCell(x, "onfile"))}
          theirs={worksCell(r, "candidate")}
        />
        <Row
          label="iD on byline"
          testId="orcid-compare-row-byline"
          ours={<span className="text-muted-foreground">Not applicable</span>}
          held={heldCell((x) => bylineCell(x, "onfile"))}
          theirs={bylineCell(r, "candidate")}
        />
        {email ? (
          <Row
            label="Email"
            testId="orcid-compare-row-email"
            ours={
              email.detail?.email ?? (
                <span className="text-muted-foreground">Their address on file</span>
              )
            }
            held={heldCell(emailCell)}
            theirs={emailCell(r)}
          />
        ) : null}

        {context.length > 0 ? (
          <Fold
            title="Context"
            note={`${plural(context.length, "field")}, not scored${
              contextOpen
                ? contested
                  ? `. Open because ${rows.length > 1 ? "more than one candidate competes" : "a different iD is on file"}`
                  : ""
                : strong && !contested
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
              {single ? null : (
                <>
                  <span className="text-muted-foreground">Candidate </span>
                  <span className={MONO}>{r.orcid}</span>
                  {" · "}
                </>
              )}
              <span className="text-muted-foreground">Found by </span>
              {evidenceSources(sources).length > 0
                ? evidenceSources(sources).map((s) => ORCID_SOURCE_LABEL[s]).join(", ")
                : foundBy(r)}
              {r.sourceNote ? `. The iD is printed ${r.sourceNote}` : ""}
            </span>
            {r.flagged ? (
              <span className="text-apollo-amber" data-testid="orcid-queue-flagged">
                Flagged for the library by a unit administrator
                {r.flagged.note ? `: “${r.flagged.note}”` : ""}
              </span>
            ) : null}
            {d?.nameOnly ? (
              <span className="text-apollo-amber" data-testid="orcid-queue-name-only">
                Found by name search only
              </span>
            ) : null}
            <Scored of={facts?.ids[r.orcid]} />
            {heldRow && heldRow.sources.length > 0 ? (
              <span data-testid="orcid-compare-origin-onfile">
                <span className="text-muted-foreground">On file </span>
                <span className={MONO}>{held!.orcid}</span>
                {" · "}
                <span className="text-muted-foreground">Found by </span>
                {heldRow.sources.map((s) => ORCID_SOURCE_LABEL[s]).join(", ")}
              </span>
            ) : null}
            {heldRow ? <Scored of={facts?.ids[heldRow.orcid]} /> : null}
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
        {pubs(r, "candidate")}
        {held ? (
          <div className="border-apollo-border flex min-w-0 flex-col gap-2.5 border-t pt-3">
            {heldRow ? (
              pubs(heldRow, "onfile")
            ) : (
              <span className="text-muted-foreground" data-testid="orcid-compare-onfile-unscored">
                On file · <span className={MONO}>{held.orcid}</span>: not scored yet by the weekly
                evidence run, so its works are not stored.
              </span>
            )}
          </div>
        ) : null}
      </section>
    </div>
  );
}

/** When a pair entered the queue and when it was last scored, as known. */
function Scored({ of }: { of: OrcidCompareIdFacts | undefined }) {
  const parts = [
    of?.firstQueuedAt ? `In the queue since ${dateTime(of.firstQueuedAt)}` : null,
    of?.scoredAt ? `Evidence last scored ${dateTime(of.scoredAt)}` : null,
  ].filter(Boolean);
  return parts.length > 0 ? <span className={SUB}>{parts.join(" · ")}</span> : null;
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

export const listId = (k: ListKey, w: Which) => `orcid-compare-list-${k}${sfx(w)}`;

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
  id,
  onFile,
  group: g,
  cwid,
  pmBaseUrl,
  byline,
  focusRef,
}: {
  /** The list's element id, which the count that opens it controls. */
  id: string;
  /** The iD on file's works, when the candidate's are on the card too. */
  onFile: boolean;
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
      id={id}
      role="group"
      aria-label={`${onFile ? "On file: " : ""}${HEADING[g.k]}, ${fmt(g.n)}`}
      tabIndex={-1}
      className="outline-none focus-visible:ring-2 focus-visible:ring-[#2a2421]/30"
      data-testid={id}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 pt-1.5">
        <span className={EYEBROW}>
          {onFile ? "On file · " : ""}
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
        <span className={SUB} data-testid={`${id}-short`}>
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
