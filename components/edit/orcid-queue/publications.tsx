"use client";

/** A candidate iD's publications in the ORCID queue: ORCID vs. ReCiter, the
 *  byline papers and their caveats. */
import { ChevronRight } from "lucide-react";
import { useState } from "react";

import { CARD, CHIP, EYEBROW, fmt, LINK, MONO } from "@/components/edit/orcid-queue/shared";
import { PubJournal, PubTitle } from "@/components/publication/pub-html";
import {
  holderList,
  pmCurateHref,
  RECITER_WORK_STATUS_LABEL,
  RECITER_WORK_STATUSES,
  workHref,
  type OrcidBylineContests,
  type OrcidBylineDetail,
  type OrcidBylineSource,
  type OrcidQueueCard,
  type OrcidQueueRow,
  type OrcidQueueWork,
  type ReciterWorkStatus,
} from "@/lib/edit/orcid-queue";
import { cn } from "@/lib/utils";

type PubTab = "orcid" | "both" | "rec" | "byline";

const STATUS_TONE: Record<ReciterWorkStatus, string> = {
  accepted: "bg-apollo-slate-tint text-apollo-slate",
  pending: "bg-apollo-slate-tint text-apollo-slate",
  rejected: "bg-apollo-amber-tint text-apollo-amber",
  not_retrieved: "bg-apollo-surface-2 text-muted-foreground",
  not_in_pubmed: "bg-apollo-surface-2 text-muted-foreground",
  no_ids: "bg-apollo-surface-2 text-muted-foreground",
};

const STATUS_SHORT: Record<ReciterWorkStatus, string> = {
  accepted: "accepted",
  pending: "pending",
  rejected: "rejected",
  not_retrieved: "not retrieved",
  not_in_pubmed: "not in PubMed",
  no_ids: "with no identifiers",
};

/** The Publication Manager action for a new work (v2.1): review a pending or
 *  rejected paper on the scholar's curate page; add a DOI PubMed lacks on its
 *  Add tab. Null otherwise, or without an https PM base. */
export function pmActionOf(
  w: OrcidQueueWork,
  cwid: string,
  base: string | null,
): { href: string; label: string } | null {
  if (w.status === "pending" || w.status === "rejected") {
    const href = pmCurateHref(base, cwid);
    return href ? { href, label: "Review in Publication Manager" } : null;
  }
  if (w.status === "not_in_pubmed" && w.doi) {
    const href = pmCurateHref(base, cwid, { doi: w.doi });
    return href ? { href, label: "Add in Publication Manager" } : null;
  }
  return null;
}

/** The new works by ReCiter status (v2.1), from the ETL's counts. */
function WorkStatusSummary({ row: r }: { row: OrcidQueueRow }) {
  const ws = r.detail?.workStatus;
  if (!ws || r.newWorks === 0) return null;
  const parts = RECITER_WORK_STATUSES.flatMap((st) =>
    ws.counts[st] ? [`${fmt(ws.counts[st]!)} ${STATUS_SHORT[st]}`] : [],
  );
  if (ws.unknown > 0) parts.push(`${fmt(ws.unknown)} status unknown`);
  const sentences = [
    ...(parts.length > 0 ? [`ReCiter: ${parts.join(" · ")}`] : []),
    ...(ws.acceptedInReciter > 0
      ? [`${fmt(ws.acceptedInReciter)} accepted in ReCiter counted as shared`]
      : []),
    ...(!ws.reciterRead ? ["ReCiter could not be read on the last run"] : []),
    ...((ws.pubmedUnknown ?? 0) > 0
      ? [`PubMed lookup unavailable on the last run for ${fmt(ws.pubmedUnknown!)} DOI-only works`]
      : []),
  ];
  return (
    <p
      className="text-muted-foreground m-0 text-[12.5px]"
      data-testid="orcid-queue-work-status-summary"
    >
      {sentences.join(". ")}
    </p>
  );
}

export function Publications({
  card,
  row: r,
  pmBaseUrl,
}: {
  card: OrcidQueueCard;
  row: OrcidQueueRow;
  pmBaseUrl: string | null;
}) {
  const onlyOrcid = r.newWorks;
  const both = r.shared;
  const byline = r.detail?.byline;
  const uncounted = byline?.uncounted ?? 0;
  const onByline = (byline?.total ?? 0) + uncounted;
  // Opens on the first non-empty list.
  const [tab, setTab] = useState<PubTab>(
    onlyOrcid > 0 ? "orcid" : both > 0 ? "both" : onByline > 0 ? "byline" : "rec",
  );
  // ponytail: counts, not lists, for "Only in ReCiter": the ETL keeps a capped
  // sample of shared papers, so the exact set of the scholar's papers missing
  // from the record isn't known here. List it when PR B stores the overlap.
  const onlyRec = Math.max(0, card.reciterTotal - r.shared);
  const total = onlyOrcid + both + onlyRec;
  const pm = pmCurateHref(pmBaseUrl, card.cwid);
  // "Only on ORCID" is the one count that can point to someone else's record,
  // so it is the only one that warns (coral) — and only when it is above 0 and
  // there are publications here to compare with.
  const warn = onlyOrcid > 0 && card.reciterTotal > 0;
  const tabs: Array<{ k: PubTab; label: string; n: number; swatch: string }> = [
    {
      k: "orcid",
      label: "Only on ORCID",
      n: onlyOrcid,
      swatch: warn ? "bg-apollo-coral-tint-border" : "bg-apollo-rail-border",
    },
    { k: "both", label: "In both", n: both, swatch: "bg-apollo-slate" },
    { k: "rec", label: "Only in ReCiter", n: onlyRec, swatch: "bg-apollo-rail-border" },
  ];
  const sharedList = r.detail?.shared ?? [];
  return (
    <div
      className={cn(CARD, "flex min-w-0 flex-col gap-3 px-4 py-3.5 text-[13.5px]")}
      data-testid="orcid-queue-pubs"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className={EYEBROW}>Publications · ORCID vs. ReCiter</span>
        <span className="text-muted-foreground text-[12.5px]">
          {fmt(r.worksTotal)} on ORCID · {fmt(card.reciterTotal)} in ReCiter
        </span>
      </div>
      {total > 0 ? (
        <div className="flex h-[6px] gap-[2px] overflow-hidden rounded-full" aria-hidden>
          {tabs.map((t) =>
            t.n > 0 ? <span key={t.k} className={t.swatch} style={{ flex: t.n }} /> : null,
          )}
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2" role="tablist">
        {[
          ...tabs,
          // Not a share of ORCID vs. ReCiter (these papers are in the other lists too),
          // so it has a tab but no segment in the bar.
          ...(byline
            ? [
                {
                  k: "byline" as const,
                  label: "iD on byline",
                  n: onByline,
                  swatch: "bg-apollo-amber",
                },
              ]
            : []),
        ].map((t) => (
          <button
            key={t.k}
            type="button"
            role="tab"
            aria-selected={tab === t.k}
            onClick={() => setTab(t.k)}
            className={cn(
              "inline-flex items-center gap-2 rounded-md border px-2.5 py-1 text-[13px]",
              tab === t.k
                ? "bg-apollo-surface-2 border-[#5c574d] font-semibold"
                : t.k === "orcid" && warn
                  ? "border-apollo-coral-tint-border bg-apollo-coral-tint text-apollo-coral-foreground"
                  : "border-apollo-border-strong bg-apollo-surface",
            )}
            data-testid={`orcid-queue-pubs-${t.k}`}
          >
            <span className={cn("size-2.5 rounded-[2px]", t.swatch)} aria-hidden />
            {t.label}
            <span className="tabular-nums">{fmt(t.n)}</span>
          </button>
        ))}
      </div>

      {tab === "orcid" ? (
        <>
          <span className="font-semibold">
            {onlyOrcid === 0
              ? "Every work on the ORCID record is also in ReCiter."
              : `${fmt(onlyOrcid)} of ${fmt(r.worksTotal)} works on the ORCID record aren't in ReCiter`}
          </span>
          <WorkStatusSummary row={r} />
          <ul className="m-0 flex list-none flex-col p-0">
            {r.newWorksSample.map((w, i) => (
              <PubItem
                key={i}
                title={w.title ? <PubTitle value={w.title} /> : "Untitled work"}
                year={w.year}
                meta={w.source}
                ids={{ doi: w.doi, pmid: w.pmid }}
                href={workHref(w)}
                status={w.status ?? null}
                pm={pmActionOf(w, r.cwid, pmBaseUrl)}
              />
            ))}
          </ul>
        </>
      ) : tab === "both" ? (
        <>
          <span className="font-semibold">
            {both === 0
              ? "No works appear in both."
              : `${fmt(both)} works appear on ORCID and in ReCiter`}
          </span>
          <ul className="m-0 flex list-none flex-col p-0">
            {sharedList.map((p) => (
              <PubItem
                key={p.pmid}
                title={p.title ? <PubTitle value={p.title} /> : `PMID ${p.pmid}`}
                year={p.year}
                meta={p.journal ? <PubJournal as="span" value={p.journal} /> : null}
                ids={{ doi: p.doi, pmid: p.pmid }}
                href={workHref(p)}
                status={null}
                pm={null}
              />
            ))}
          </ul>
          {both > sharedList.length && sharedList.length > 0 ? (
            <span className="text-muted-foreground text-[12.5px]">
              Showing {fmt(sharedList.length)} of {fmt(both)}.
            </span>
          ) : null}
        </>
      ) : tab === "byline" && byline ? (
        <>
          <span className="font-semibold">
            {onByline === 0
              ? "No accepted paper prints this iD next to the scholar's name in PubMed."
              : `${fmt(onByline)} accepted ${onByline === 1 ? "paper prints" : "papers print"} this iD next to the scholar's name`}
          </span>
          {onByline > 0 ? <BylineCaveats byline={byline} /> : null}
          {uncounted > 0 ? (
            <span
              className="text-muted-foreground text-[12.5px]"
              data-testid="orcid-queue-byline-uncounted"
            >
              {uncounted === 1
                ? "1 is only in Crossref and doesn't count toward the match strength."
                : `${fmt(uncounted)} are only in Crossref and don't count toward the match strength.`}
            </span>
          ) : null}
          <ul className="m-0 flex list-none flex-col p-0">
            {byline.papers.map((p) => (
              <PubItem
                key={p.pmid}
                title={p.title ? <PubTitle value={p.title} /> : `PMID ${p.pmid}`}
                year={p.year}
                meta={
                  <>
                    {p.journal ? <PubJournal as="span" value={p.journal} /> : null}
                    <span className="block">{bylineSourceLabel(p.sources)}</span>
                  </>
                }
                ids={{ doi: p.doi, pmid: p.pmid }}
                href={workHref(p)}
                status={null}
                pm={null}
              />
            ))}
          </ul>
          {onByline > byline.papers.length && byline.papers.length > 0 ? (
            <span className="text-muted-foreground text-[12.5px]">
              Showing {fmt(byline.papers.length)} of {fmt(onByline)}.
            </span>
          ) : null}
        </>
      ) : (
        <span className="font-semibold">
          {card.reciterTotal === 0
            ? "ReCiter has no accepted publications for this scholar."
            : onlyRec === 0
              ? "Every ReCiter publication is on this ORCID record."
              : `${fmt(onlyRec)} of the scholar's ${fmt(card.reciterTotal)} ReCiter publications aren't on this ORCID record`}
        </span>
      )}

      {pm &&
      (tab === "rec" ? onlyRec > 0 : tab === "orcid" && onlyOrcid > r.newWorksSample.length) ? (
        <a href={pm} target="_blank" rel="noreferrer" className={cn(LINK, "text-[13px]")}>
          Open {card.name.split(",")[0]} in Publication Manager ↗
        </a>
      ) : null}
    </div>
  );
}

const BYLINE_SOURCE_LABEL: Record<OrcidBylineSource, string> = {
  pubmed: "PubMed",
  crossref: "Crossref",
};

/** An earlier run's paper has no `sources`: it read PubMed alone. */
const bylineSourceLabel = (sources: readonly OrcidBylineSource[] = ["pubmed"]) =>
  `in ${sources.map((x) => BYLINE_SOURCE_LABEL[x]).join(" and ")}`;

/** What on the bylines points the other way, as sentences. */
export function bylineContestText(b: OrcidBylineContests): string {
  return [
    ...(b.otherHolders.length > 0
      ? [`Also tied to ${holderList(b.otherHolders)}: on their accepted papers, or on file for them.`]
      : []),
    ...(b.otherIds.length > 0
      ? [`The scholar's accepted papers also print ${b.otherIds.join(", ")}.`]
      : []),
    ...(b.rejected > 0
      ? [
          `${fmt(b.rejected)} rejected ${b.rejected === 1 ? "paper prints" : "papers print"} this iD there too.`,
        ]
      : []),
  ].join(" ");
}

/** The contests. A counted one keeps the byline papers out of the match strength
 *  (`bylineBandPapers`); one only in Crossref, while Crossref doesn't count, does not. */
function BylineCaveats({ byline: b }: { byline: OrcidBylineDetail }) {
  const counted = bylineContestText(b);
  const uncounted = b.uncountedContests ? bylineContestText(b.uncountedContests) : "";
  return (
    <>
      {counted ? (
        <p
          className="text-apollo-amber m-0 text-[12.5px]"
          data-testid="orcid-queue-byline-caveats"
        >
          {counted} The byline papers don&rsquo;t raise the match strength.
        </p>
      ) : null}
      {uncounted ? (
        <p
          className="text-apollo-amber m-0 text-[12.5px]"
          data-testid="orcid-queue-byline-crossref-caveats"
        >
          Only in Crossref: {uncounted} This doesn&rsquo;t change the match strength. Check it
          before confirming.
        </p>
      ) : null}
    </>
  );
}

export function PubItem({
  title,
  year,
  meta,
  ids,
  href,
  status,
  pm,
}: {
  title: React.ReactNode;
  year: number | null;
  meta: React.ReactNode;
  ids: { doi: string | null; pmid: string | null };
  href: string | null;
  status: ReciterWorkStatus | null;
  pm: { href: string; label: string } | null;
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const idList = [
    ...(ids.doi ? [{ label: "DOI", value: ids.doi }] : []),
    ...(ids.pmid ? [{ label: "PMID", value: ids.pmid }] : []),
  ];
  return (
    <li className="border-apollo-border border-t py-2.5" data-testid="orcid-queue-work">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="grid w-full grid-cols-[16px_minmax(0,1fr)_44px_minmax(90px,150px)] items-start gap-x-3 text-left"
      >
        <ChevronRight
          className={cn(
            "text-muted-foreground mt-0.5 size-3.5 transition-transform",
            open && "rotate-90",
          )}
          aria-hidden
        />
        <span className="text-foreground">{title}</span>
        <span className="text-muted-foreground tabular-nums">{year ?? ""}</span>
        <span className="text-muted-foreground text-[12.5px]">{meta}</span>
      </button>
      {status || pm ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-2 pl-7">
          {status ? (
            <span className={cn(CHIP, STATUS_TONE[status])} data-testid="orcid-queue-work-status">
              {status === "rejected"
                ? "Rejected in ReCiter: re-review"
                : RECITER_WORK_STATUS_LABEL[status]}
            </span>
          ) : null}
          {pm ? (
            <a
              href={pm.href}
              target="_blank"
              rel="noreferrer"
              className={cn(LINK, "text-[12.5px]")}
              data-testid="orcid-queue-work-pm"
            >
              {pm.label}
            </a>
          ) : null}
        </div>
      ) : null}
      {open ? (
        <div className="mt-2 flex flex-col gap-1 pl-7 text-[12.5px]">
          {idList.length === 0 ? (
            <span className="text-muted-foreground">No DOI or PMID on this work.</span>
          ) : (
            idList.map((id) => (
              <span key={id.label} className="flex items-baseline gap-3">
                <span className="text-muted-foreground w-10">{id.label}</span>
                <span className={MONO}>{id.value}</span>
                <button
                  type="button"
                  className={cn(LINK, "text-[12px]")}
                  onClick={() => {
                    void navigator.clipboard?.writeText(id.value).catch(() => {});
                    setCopied(id.label);
                    setTimeout(() => setCopied(null), 1500);
                  }}
                >
                  {copied === id.label ? "Copied" : "Copy"}
                </button>
              </span>
            ))
          )}
          {href ? (
            <a href={href} target="_blank" rel="noreferrer" className={LINK}>
              Open the work ↗
            </a>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
