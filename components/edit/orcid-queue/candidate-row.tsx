"use client";

/** One candidate iD in the ORCID queue's scholar panel: the table row and,
 *  opened, its evidence (competitor callout, names and signals). */
import { ArrowLeftRight, Check, ChevronRight, Minus } from "lucide-react";

import {
  CARD,
  EYEBROW,
  fmt,
  LINK,
  MONO,
  type Outcome,
  FirstLookNote,
  TierChip,
  useCompareView,
} from "@/components/edit/orcid-queue/shared";
import { FlagForLibrary } from "@/components/edit/orcid-queue/flag-for-library";
import { Publications } from "@/components/edit/orcid-queue/publications";
import { Button } from "@/components/ui/button";
import { ORCID_URL_PREFIX } from "@/lib/edit/orcid";
import {
  bylineBandPapers,
  competitorRules,
  evidenceSources,
  isOrcidCandidateSource,
  ORCID_QUEUE_BAND_LABEL,
  ORCID_SOURCE_LABEL,
  ORCID_SURNAME_RULE_LABEL,
  pmCurateHref,
  tierLabel,
  weakKind,
  type OrcidInstitutionPair,
  type OrcidQueueCard,
  type OrcidQueueRow,
} from "@/lib/edit/orcid-queue";
import { cn } from "@/lib/utils";

const INST_LONG = (r: OrcidQueueRow) =>
  r.instMatch && r.historyMatch
    ? "Institution and history on record"
    : r.historyMatch
      ? "Past institution on record"
      : r.instMatch
        ? "Institution on record"
        : "No institution";
const INST_SHORT = (r: OrcidQueueRow) =>
  r.instMatch && r.historyMatch
    ? "On record + history"
    : r.historyMatch
      ? "History only"
      : r.instMatch
        ? "On record"
        : "None";

export function foundBy(r: OrcidQueueRow): string {
  const sources = evidenceSources(r.sources.filter(isOrcidCandidateSource));
  if (sources.length >= 2) return `${sources.length} sources agree`;
  return sources[0] ? ORCID_SOURCE_LABEL[sources[0]] : "Unknown";
}

export function nameVerdict(r: OrcidQueueRow): string {
  const d = r.detail;
  if (r.nameAgrees)
    return `same ${d?.names.surnameRule ? ORCID_SURNAME_RULE_LABEL[d.names.surnameRule].replace(/^same /, "") : "surname"}, full given name`;
  if (!d) return "names differ";
  return !d.names.givenAgrees && !d.names.surnameRule
    ? "given name and surname"
    : !d.names.givenAgrees
      ? "given name"
      : "surname";
}

export function orcidDisplayName(r: OrcidQueueRow): { main: string | null; aka: string[] } {
  const n = r.detail?.names.orcid;
  if (!n) return { main: null, aka: [] };
  const full = [n.given, n.family].filter(Boolean).join(" ") || null;
  const main = n.credit ?? full;
  const aka = [...new Set([...(n.credit && full ? [full] : []), ...n.other])].filter(
    (x) => x && x !== main,
  );
  return { main, aka };
}

// Fits the detail panel at a ~1380px window (list 300px): 870px of columns and gaps.
export const GRID =
  "grid grid-cols-[28px_minmax(156px,1fr)_84px_minmax(140px,1.2fr)_124px_132px_minmax(130px,1fr)] items-start gap-x-3 px-4";

export function CandidateRow({
  card,
  row: r,
  isBest,
  isOpen,
  outcome,
  onToggle,
  onOpen,
  onShared,
  canDecide,
  busy,
  pmBaseUrl,
  conflict,
  onDismiss,
}: {
  card: OrcidQueueCard;
  row: OrcidQueueRow;
  isBest: boolean;
  isOpen: boolean;
  outcome: Outcome | null;
  onToggle: () => void;
  onOpen: (orcid: string) => void;
  /** v3 B2: decide an iD shared with another scholar. */
  onShared: (shared: { cwid: string; name: string; belongs: boolean }) => void;
  canDecide: boolean;
  busy: boolean;
  pmBaseUrl: string | null;
  conflict: boolean;
  onDismiss: () => void;
}) {
  const name = orcidDisplayName(r);
  const pct = r.worksTotal > 0 ? Math.min(100, (r.shared / r.worksTotal) * 100) : 0;
  const struck = outcome === "dismissed" || outcome === "undone";
  const pending = !outcome && !r.autoConfirmed;
  return (
    <div
      className={cn(
        "border-apollo-border border-b",
        pending && weakKind(r) === "conflicting"
          ? "bg-apollo-coral-tint"
          : isOpen && "bg-apollo-surface-2",
      )}
      data-testid={`orcid-queue-row-${r.cwid}-${r.orcid}`}
    >
      {/* A div, not a <button>: the iD inside is a link people click and copy. */}
      <div
        role="button"
        tabIndex={0}
        onClick={(e) => {
          // Selecting text to copy it shouldn't toggle the row.
          if (!window.getSelection()?.isCollapsed) return;
          if ((e.target as HTMLElement).closest("a")) return;
          onToggle();
        }}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
          e.preventDefault();
          onToggle();
        }}
        aria-expanded={isOpen}
        className={cn(
          GRID,
          "w-full cursor-pointer py-3.5 text-left text-[13.5px]",
          struck && "opacity-55",
        )}
      >
        <ChevronRight
          className={cn(
            "text-muted-foreground mt-1 size-4 transition-transform",
            isOpen && "rotate-90",
          )}
          aria-hidden
        />
        <span className="flex flex-col gap-0.5">
          <a
            href={`${ORCID_URL_PREFIX}${r.orcid}`}
            target="_blank"
            rel="noreferrer"
            className={cn(
              MONO,
              "w-fit text-[13px] hover:underline",
              outcome === "dismissed" && "line-through",
            )}
          >
            {r.orcid}
          </a>
          {isBest && pending ? (
            <span className="text-apollo-slate text-[11.5px] font-semibold">Best match</span>
          ) : null}
          {outcome || r.autoConfirmed ? (
            <span
              className={cn(
                "text-[11.5px] font-semibold",
                outcome === "confirmed" || (r.autoConfirmed && !outcome)
                  ? "text-apollo-slate"
                  : "text-destructive",
              )}
              data-testid="orcid-queue-outcome"
            >
              {outcome === "confirmed"
                ? conflict
                  ? "Replaced the iD on file"
                  : "Confirmed"
                : outcome === "undone"
                  ? "Undone"
                  : outcome === "dismissed"
                    ? "Not this person"
                    : "Confirmed by email"}
            </span>
          ) : null}
        </span>
        <span>
          <TierChip of={r} />
          <FirstLookNote of={r} className="mt-0.5" />
        </span>
        <span className="flex flex-col gap-0.5">
          <span className="flex items-center gap-1.5">
            {r.nameAgrees ? <Check className="text-apollo-slate size-3.5" aria-hidden /> : null}
            <span className={name.main ? undefined : "text-muted-foreground"}>
              {name.main ?? "Name not public"}
            </span>
          </span>
          <span
            className={cn(
              "text-[12.5px]",
              r.nameAgrees ? "text-apollo-slate" : "text-apollo-amber",
            )}
          >
            {r.nameAgrees ? "Agrees" : "Differs"}: {nameVerdict(r)}
          </span>
        </span>
        <span
          className={cn(
            "flex items-center gap-2",
            !(r.instMatch || r.historyMatch) && "text-muted-foreground",
          )}
        >
          <span
            className={cn(
              "size-2 shrink-0 rounded-full border",
              r.instMatch || r.historyMatch ? "border-apollo-slate" : "border-apollo-border-strong",
              r.instMatch && r.historyMatch && "bg-apollo-slate",
            )}
            aria-hidden
          />
          {INST_SHORT(r)}
        </span>
        {r.worksTotal === 0 ? (
          <span className="text-muted-foreground" data-testid="orcid-queue-no-works">
            No works on ORCID
          </span>
        ) : (
          <span className="flex flex-col gap-1">
            <span className="flex items-baseline justify-between gap-2">
              <span className="font-semibold">{fmt(r.shared)} shared</span>
              <span className="text-muted-foreground text-[12.5px]">of {fmt(r.worksTotal)}</span>
            </span>
            <span
              className="bg-apollo-rail-border h-[5px] overflow-hidden rounded-full"
              aria-hidden
            >
              <span className="bg-apollo-slate block h-full" style={{ width: `${pct}%` }} />
            </span>
          </span>
        )}
        <span className="flex flex-col gap-0.5">
          <span className={r.sources.length >= 2 ? "text-apollo-slate font-semibold" : undefined}>
            {foundBy(r)}
          </span>
          {r.detail?.byline?.total ? (
            <span
              className="text-muted-foreground text-[12.5px]"
              data-testid="orcid-queue-byline-count"
            >
              On {fmt(r.detail.byline.total)} {r.detail.byline.total === 1 ? "byline" : "bylines"}
              {bylineBandPapers(r.detail.byline) === 0 ? " (contested)" : ""}
            </span>
          ) : null}
          {r.competitor ? (
            <span
              className={cn(
                "flex items-center gap-1 text-[12.5px]",
                weakKind(r) === "conflicting"
                  ? "text-apollo-coral-foreground"
                  : "text-apollo-amber",
              )}
            >
              <ArrowLeftRight className="size-3 shrink-0" aria-hidden />
              Competitor
            </span>
          ) : null}
        </span>
      </div>

      {isOpen ? (
        <div className="flex flex-col gap-4 px-4 pt-1 pb-5 sm:pl-[52px]">
          {r.competitor ? (
            <CompetitorCallout
              card={card}
              row={r}
              onOpen={onOpen}
              onShared={canDecide && pending && !busy ? onShared : null}
            />
          ) : null}
          <div className="grid gap-4 xl:grid-cols-[minmax(240px,0.8fr)_minmax(0,2fr)]">
            <NameAndSignals card={card} row={r} pmBaseUrl={pmBaseUrl} />
            <Publications card={card} row={r} pmBaseUrl={pmBaseUrl} />
          </div>
          {canDecide && r.autoConfirmed && !outcome && card.onFile?.lockedTo === "librarian" ? (
            <span className="text-muted-foreground text-[13px]" data-testid="orcid-queue-undo-locked">
              Confirmed from a verified email. Only a librarian can undo it.
            </span>
          ) : canDecide && r.autoConfirmed && !outcome ? (
            <div className="flex items-center gap-3">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={onDismiss}
                className="text-[13px]"
                data-testid="orcid-queue-undo"
              >
                Undo
              </Button>
              <span className="text-muted-foreground text-[13px]">
                Takes the iD off file and marks it Not this person.
              </span>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export const COMPETITOR_RULES: Record<1 | 2 | 3, { title: string; text: string }> = {
  1: {
    title: "Same-surname scholar",
    text: "Another WCM scholar with the same surname has at least 3 papers on this ORCID record that this scholar hasn't accepted. The works could be theirs.",
  },
  2: {
    title: "Another plausible iD",
    text: "This scholar has another candidate iD that also shares at least 3 papers, or one that couldn't be fetched in this run. Only one can be theirs.",
  },
  3: {
    title: "iD shared with another scholar",
    text: "This iD is also a candidate for another scholar who shares at least 3 papers with it. It has two plausible owners.",
  },
};

export function CompetitorCallout({
  card,
  row: r,
  onOpen,
  openLabel = "Open this iD",
  onShared,
  onOpenScholar,
}: {
  /** `ORCID_COMPARE_VIEW`: open a competing scholar in this page. Their name
   *  is then the link; one outside a unit administrator's units stays text. */
  onOpenScholar?: (cwid: string) => void;
  card: OrcidQueueCard;
  row: OrcidQueueRow;
  onOpen: (orcid: string) => void;
  /** What rule 2's action is called: the compare card compares the iD. */
  openLabel?: string;
  /** v3 B2: rule 3's Belongs to / Not either; null = read-only or decided. */
  onShared: ((shared: { cwid: string; name: string; belongs: boolean }) => void) | null;
}) {
  const compare = useCompareView();
  const rules = competitorRules(r);
  const who = (rule: 1 | 2 | 3): React.ReactNode[] => {
    if (rule === 2)
      return r.competitorOrcids.map((o) => {
        const i = card.candidates.findIndex((c) => c.orcid === o.orcid);
        const c = card.candidates[i];
        const onFile = card.onFile?.orcid === o.orcid;
        return (
          <WhoRow
            key={o.orcid}
            primary={
              <a
                href={`${ORCID_URL_PREFIX}${o.orcid}`}
                target="_blank"
                rel="noreferrer"
                className={cn(MONO, "hover:underline")}
              >
                {o.orcid}
              </a>
            }
            meta={
              onFile
                ? `On file now for this scholar · ${card.onFile?.name ?? "name not public"}`
                : c
                  ? `Candidate ${i + 1} · ${compare ? tierLabel(c, true) : ORCID_QUEUE_BAND_LABEL[c.band]} · ${fmt(c.shared)} of ${fmt(c.worksTotal)} shared`
                  : o.shared === null
                    ? "Couldn't be fetched this run"
                    : `${fmt(o.shared)} shared`
            }
            actions={c && !onFile ? [{ label: openLabel, onClick: () => onOpen(o.orcid) }] : []}
          />
        );
      });
    const listed = r.competitors.filter((c) => (rule === 3) === (c.reason === "same_id"));
    const firstOutside = listed.findIndex((c) => c.cwid === null);
    return listed
      .map((c, i) => {
        const cwid = c.cwid;
        return (
          <WhoRow
            key={cwid ?? `outside-${i}`}
            flag={
              i === firstOutside ? <FlagForLibrary cwid={card.cwid} orcid={r.orcid} /> : undefined
            }
            primary={
              cwid === null ? (
                "Someone outside your units"
              ) : (
                <>
                  {onOpenScholar && c.name !== cwid ? (
                    <button
                      type="button"
                      onClick={() => onOpenScholar(cwid)}
                      className={LINK}
                      data-testid={`orcid-queue-open-scholar-${cwid}`}
                    >
                      {c.name}
                    </button>
                  ) : (
                    c.name
                  )}{" "}
                  <span className={MONO}>{cwid}</span>
                </>
              )
            }
            meta={
              rule === 3
                ? `Also a candidate for this iD · ${c.shared ?? "3+"} shared`
                : `Holds ${c.shared ?? "3+"} of this record's papers`
            }
            note={
              rule === 3 && onShared && cwid === null
                ? "A librarian decides an iD shared with this person."
                : undefined
            }
            actions={
              rule === 3 && onShared && cwid !== null
                ? [
                    {
                      label: `Belongs to ${c.name}`,
                      onClick: () => onShared({ cwid, name: c.name ?? cwid, belongs: true }),
                    },
                    {
                      label: "Not either",
                      onClick: () => onShared({ cwid, name: c.name ?? cwid, belongs: false }),
                    },
                  ]
                : []
            }
          />
        );
      });
  };
  return (
    <div
      className="border-apollo-amber-tint-border bg-apollo-amber-tint flex flex-col gap-3 rounded-lg border px-4 py-3.5 text-[13.5px]"
      data-testid="orcid-queue-competitor"
    >
      {(rules.length > 0 ? rules : [null]).map((rule) => (
        <div key={rule ?? "unknown"} className="flex flex-col gap-2">
          <span className="flex items-center gap-2">
            <ArrowLeftRight className="text-apollo-amber size-3.5" aria-hidden />
            <span className="text-apollo-amber font-semibold">Competitor</span>
            {rule ? (
              <span>
                Rule {rule} · {COMPETITOR_RULES[rule].title}
              </span>
            ) : null}
          </span>
          <span className="text-[#3a3532]">
            {rule
              ? COMPETITOR_RULES[rule].text
              : "The weekly evidence run flagged a competitor but recorded no detail."}
          </span>
          {rule ? <div className="flex flex-col gap-1.5">{who(rule)}</div> : null}
        </div>
      ))}
      <span className="text-apollo-amber text-[12.5px]">
        A competitor keeps an iD out of Strong and out of email auto-confirm, so it stays at
        Moderate or {compare ? "Conflicting" : "Weak"} for one-at-a-time review.
      </span>
    </div>
  );
}

/** A unit administrator's "Flag for the library" on the pair, for the librarians. */
export function FlaggedLine({ note }: { note: string | null }) {
  return (
    <li className="text-apollo-amber flex gap-2.5" data-testid="orcid-queue-flagged">
      Flagged for the library by a unit administrator{note ? `: “${note}”` : ""}
    </li>
  );
}

function WhoRow({
  primary,
  meta,
  actions,
  note,
  flag,
}: {
  primary: React.ReactNode;
  meta: string;
  actions: Array<{ label: string; onClick: () => void }>;
  /** Why there are no actions, when that needs saying. */
  note?: string;
  /** Someone outside a unit administrator's units: "Flag for the library",
   *  which renders nothing unless `FlagView` is on. */
  flag?: React.ReactNode;
}) {
  return (
    <div className="border-apollo-amber-tint-border bg-apollo-surface flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-md border px-3 py-2">
      <span>{primary}</span>
      <span className="text-muted-foreground text-[12.5px]">{meta}</span>
      {flag ? <span className="ml-auto">{flag}</span> : null}
      {actions.length > 0 ? (
        <span className="ml-auto flex gap-3">
          {actions.map((a) => (
            <button
              key={a.label}
              type="button"
              onClick={a.onClick}
              className={cn(LINK, "text-[13px]")}
            >
              {a.label}
            </button>
          ))}
        </span>
      ) : note ? (
        <span className="text-muted-foreground ml-auto text-[12.5px]">{note}</span>
      ) : null}
    </div>
  );
}

const SOURCE_SIDE: Record<OrcidInstitutionPair["ours"]["source"], string> = {
  wcm: "WCM",
  education: "Education (ASMS)",
  appointment: "External appointment",
  identity: "ReCiter Identity",
};

export const years = (start: number | null, end: number | null) =>
  // No start year on the record: "until 1997", never "?–1997".
  start ? ` ${start}–${end ?? "present"}` : end ? ` until ${end}` : "";

/** One line per ORCID affiliation, with every record of ours it matched under
 *  it: the same institution matched against WCM, education and ReCiter
 *  Identity used to repeat its name once per match. Pure. */
export function groupInstitutions(pairs: OrcidInstitutionPair[]) {
  const groups: Array<{ orcid: string; years: string; ours: string[] }> = [];
  for (const p of pairs) {
    const y = years(p.orcid.start, p.orcid.end);
    let g = groups.find((x) => x.orcid === p.orcid.name && x.years === y);
    if (!g) {
      g = { orcid: p.orcid.name, years: y, ours: [] };
      groups.push(g);
    }
    const side =
      p.ours.name === p.orcid.name
        ? SOURCE_SIDE[p.ours.source]
        : `${SOURCE_SIDE[p.ours.source]}: ${p.ours.name}`;
    if (!g.ours.includes(side)) g.ours.push(side);
  }
  // One source often spells an institution several ways: its exact match says it.
  for (const g of groups)
    g.ours = g.ours.filter((o) => !g.ours.some((x) => o.startsWith(`${x}: `)));
  return groups;
}

export const TITLE_VERDICT = {
  title_dept: "Title and department match",
  title: "Title matches",
  none: "No match",
} as const;

export const titleLine = (t: { title: string | null; department: string | null }) =>
  [t.title, t.department].filter(Boolean).join(", ") || "None on file";

function NameAndSignals({
  card,
  row: r,
  pmBaseUrl,
}: {
  card: OrcidQueueCard;
  row: OrcidQueueRow;
  pmBaseUrl: string | null;
}) {
  const d = r.detail;
  const titles = d?.titles?.orcid.title ? d.titles : null;
  const rpmRejected = d?.rpmRejected ?? 0;
  const pm = pmCurateHref(pmBaseUrl, card.cwid);
  const name = orcidDisplayName(r);
  const sources = evidenceSources(r.sources.filter(isOrcidCandidateSource));
  const signal = (on: boolean, text: React.ReactNode, sub?: React.ReactNode) => (
    <li className="flex gap-2.5">
      {on ? (
        <Check className="text-apollo-slate mt-0.5 size-3.5 shrink-0" aria-hidden />
      ) : (
        <Minus className="text-muted-foreground mt-0.5 size-3.5 shrink-0" aria-hidden />
      )}
      <span className="flex flex-col gap-0.5">
        <span className={on ? undefined : "text-muted-foreground"}>{text}</span>
        {sub ? <span className="text-muted-foreground text-[12.5px]">{sub}</span> : null}
      </span>
    </li>
  );
  return (
    <div
      className={cn(CARD, "flex flex-col gap-3 px-4 py-3.5 text-[13.5px]")}
      data-testid="orcid-queue-names"
    >
      <span className={EYEBROW}>Name</span>
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
        <dt className="text-muted-foreground text-[11.5px] tracking-[0.06em] uppercase">Scholar</dt>
        <dd className="m-0 font-semibold">{card.scholarNames.join(" / ") || card.name}</dd>
        <dt className="text-muted-foreground text-[11.5px] tracking-[0.06em] uppercase">ORCID</dt>
        <dd className="m-0 font-semibold">
          {name.main ?? <span className="text-muted-foreground font-normal">Not public</span>}
          {name.aka.length > 0 ? (
            <span className="text-muted-foreground block text-[12.5px] font-normal">
              Also known as {name.aka.join("; ")}
            </span>
          ) : null}
          <a
            href={`${ORCID_URL_PREFIX}${r.orcid}`}
            target="_blank"
            rel="noreferrer"
            className={cn(LINK, "block text-[12.5px] font-normal")}
            data-testid="orcid-queue-record-link"
          >
            Open the ORCID record ↗
          </a>
        </dd>
      </dl>
      <span
        className={cn(
          "border-apollo-border border-t pt-2.5 text-[13px]",
          r.nameAgrees ? "text-apollo-slate" : "text-apollo-amber",
        )}
      >
        {r.nameAgrees ? "Agree" : "Differ"}: {nameVerdict(r)}
      </span>
      <span className={cn(EYEBROW, "mt-1")}>Signals</span>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {signal(
          r.instMatch || r.historyMatch,
          INST_LONG(r),
          d && (d.institutions.length > 0 || d.institutionEmail) ? (
            <>
              {groupInstitutions(d.institutions).map((g, i) => (
                <span key={i} className="block" data-testid="orcid-queue-inst-group">
                  <span className="text-foreground">
                    {g.orcid}
                    {g.years}
                  </span>
                  {g.ours.map((o, j) => (
                    <span key={j} className="block pl-3">
                      ↔ {o}
                    </span>
                  ))}
                </span>
              ))}
              {d.institutionEmail ? (
                <span className="block">A Cornell email on the record: {d.institutionEmail}</span>
              ) : null}
            </>
          ) : null,
        )}
        {signal(
          r.emailVerified,
          r.emailVerified ? "Verified email" : "No verified email",
          d?.email ? `${d.email}, marked verified by ORCID` : null,
        )}
        {signal(
          sources.length >= 2,
          `Found by: ${foundBy(r)}`,
          [
            sources.length >= 2 ? sources.map((s) => ORCID_SOURCE_LABEL[s]).join(", ") : null,
            r.sourceNote ? `The iD is printed ${r.sourceNote}` : null,
          ]
            .filter(Boolean)
            .join(". ") || null,
        )}
        {r.flagged ? <FlaggedLine note={r.flagged.note} /> : null}
        {titles
          ? signal(
              titles.result !== null && r.nameAgrees,
              `Title on ORCID: ${TITLE_VERDICT[titles.result ?? "none"]}`,
              <span data-testid="orcid-queue-titles">
                <span className="block">
                  ORCID: <span className="text-foreground">{titleLine(titles.orcid)}</span>
                </span>
                <span className="block">
                  Ours: <span className="text-foreground">{titleLine(titles.ours)}</span>
                </span>
                {titles.result !== null && !r.nameAgrees ? (
                  <span className="block">Not counted: the names differ.</span>
                ) : null}
              </span>,
            )
          : null}
      </ul>
      {d?.nameOnly && (r.band === "weak" || r.band === "moderate") ? (
        <span className="text-apollo-amber text-[13px]" data-testid="orcid-queue-name-only">
          Found by name search only
        </span>
      ) : null}
      {rpmRejected > 0 ? (
        <span className="text-apollo-amber text-[13px]" data-testid="orcid-queue-rpm-rejected">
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
      ) : null}
    </div>
  );
}
