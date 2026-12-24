"use client";

/** The ORCID queue's scholar panel (right pane): the header, the iD on file,
 *  the decision bar, and the candidate rows. */
import { ArrowLeftRight, Lock } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import {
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
  useCompareView,
} from "@/components/edit/orcid-queue/shared";
import { CandidateRow, foundBy, GRID } from "@/components/edit/orcid-queue/candidate-row";
import { Button } from "@/components/ui/button";
import { ORCID_URL_PREFIX } from "@/lib/edit/orcid";
import {
  bylineBandPapers,
  competitorRules,
  ORCID_DISMISS_REASON_LABEL,
  ORCID_QUEUE_BAND_LABEL,
  tierLabel,
  type OrcidOnFile,
  type OrcidQueueCard,
  type OrcidQueueRow,
  replaceLockedLine,
} from "@/lib/edit/orcid-queue";
import { profilePath } from "@/lib/profile-url";
import { cn } from "@/lib/utils";

const ON_FILE_HOW: Record<OrcidOnFile["how"], string> = {
  self: "Confirmed by the scholar on their profile",
  proxy: "Confirmed by a proxy on the scholar's profile",
  librarian: "Confirmed by a librarian",
  unit_admin: "Confirmed by a unit administrator",
  email_verified: "Confirmed automatically from a verified email",
  authenticated: "Self-claimed by the scholar through ORCID sign-in",
  identity: "From WCM Identity, not confirmed",
};

export function onFileProvenance(f: OrcidOnFile): React.ReactNode {
  return (
    <>
      {ON_FILE_HOW[f.how]}
      {f.byName && f.how !== "self" ? (
        <>
          {" "}
          ({f.byName} <span className={MONO}>{f.by}</span>)
        </>
      ) : null}
      {f.at ? ` on ${dateTime(f.at)}` : ""}
    </>
  );
}

/** The iDs already ruled out for the scholar: which, why, who and when. */
export function RuledOut({ card, className }: { card: OrcidQueueCard; className?: string }) {
  return card.ruledOut.length > 0 ? (
    <div
      className={cn("text-muted-foreground flex flex-col gap-0.5 text-[12.5px]", className)}
      data-testid="orcid-queue-ruled-out"
    >
      <span className={EYEBROW}>Ruled out</span>
      {card.ruledOut.map((d) => (
        <span key={d.orcid}>
          <span className={MONO}>{d.orcid}</span> ·{" "}
          {d.reason ? ORCID_DISMISS_REASON_LABEL[d.reason] : "Ruled out"}
          {d.keptOrcid ? (
            <>
              {" "}
              (<span className={MONO}>{d.keptOrcid}</span>)
            </>
          ) : null}
          {d.otherCwid ? (
            <>
              {" "}
              ({d.otherName} <span className={MONO}>{d.otherCwid}</span>)
            </>
          ) : d.otherOutOfScope ? (
            " (someone outside your units)"
          ) : null}
          {d.by ? (
            <>
              {" "}
              by {d.byName} <span className={MONO}>{d.by}</span>
            </>
          ) : null}{" "}
          on {dateTime(d.at)}
        </span>
      ))}
    </div>
  ) : null;
}

export function ScholarDetail({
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
  const compare = useCompareView();
  const outcomeOf = (r: OrcidQueueRow) => outcomes[pairKey(r.cwid, r.orcid)];
  const rows = card.candidates;
  const open = openRows(card, outcomes);
  const auto = rows.find((r) => r.autoConfirmed && outcomeOf(r) !== "undone");
  const confirmed = rows.find((r) => outcomeOf(r) === "confirmed");
  const decided = !!auto || !!confirmed || (rows.length > 0 && open.length === 0);
  const ranked = rows.filter((r) => !r.autoConfirmed);
  const best = ranked[0] ?? rows[0];
  const runner = ranked[1];
  const [openId, setOpenId] = useState<string | null>(open[0]?.orcid ?? rows[0]?.orcid ?? null);
  const [alsoDismiss, setAlsoDismiss] = useState(true);
  const [retire, setRetire] = useState(false);
  const conflict = rows.some((r) => r.state === "conflict");
  /** The iD the decision bar acts on: the open row, else the best open one. */
  const target = open.find((o) => o.orcid === openId) ?? open[0];
  /** Replace is refused for this iD on file (step 6): say why, no Confirm. */
  const locked = replaceLockedLine(card.onFile);

  // C / X / N decide the open row (or the best open iD): Confirm, Not this
  // person, None of these. Same calls as the buttons.
  type KeyActions = { confirm: () => void; dismiss: () => void; none: () => void };
  const keys = useRef<(() => KeyActions) | null>(null);
  keys.current =
    canDecide && !busy && !decided && open.length > 0
      ? () => {
          const target = open.find((o) => o.orcid === openId) ?? open[0]!;
          return {
            confirm: () =>
              target.state === "conflict" && locked
                ? undefined
                : void onDecide(target, "confirm", {
                others: alsoDismiss ? open.filter((o) => o.orcid !== target.orcid) : [],
                retire,
              }),
            dismiss: () =>
              void onDecide(target, "dismiss").then((ok) => {
                if (ok) setOpenId(open.find((o) => o.orcid !== target.orcid)?.orcid ?? null);
              }),
            none: () =>
              void onDecide(open[0]!, "dismiss", { others: open.slice(1), noneOfThese: true }),
          };
        }
      : null;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const get = keys.current;
      if (isTypingTarget(e) || !get) return;
      const act =
        e.key === "c" ? "confirm" : e.key === "x" ? "dismiss" : e.key === "n" ? "none" : null;
      if (!act) return;
      e.preventDefault();
      get()[act]();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const header = (
    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
      {card.department ? <span className={EYEBROW}>{card.department}</span> : null}
      <h2 className="m-0 font-serif text-[28px] leading-tight font-normal tracking-[-0.005em]">
        {card.name}
      </h2>
      {card.title ? <span className="text-[15px] text-[#3a3532]">{card.title}</span> : null}
      <span className="text-muted-foreground flex flex-wrap items-baseline gap-3 text-[13.5px]">
        <span>
          CWID <span className={cn(MONO, "text-foreground")}>{card.cwid}</span>
          {card.netid && (
            <>
              {" · "}NetID <span className={cn(MONO, "text-foreground")}>{card.netid}</span>
            </>
          )}
        </span>
        {card.slug ? (
          <Link href={profilePath(card.slug)} prefetch={false} className={LINK} target="_blank">
            View profile ↗
          </Link>
        ) : null}
      </span>
      {card.onFile && !auto ? (
        <div
          className="border-apollo-border-strong bg-apollo-surface-2 mt-3 flex flex-col gap-0.5 rounded-lg border px-3.5 py-2.5 text-[13px]"
          data-testid="orcid-queue-on-file"
        >
          <span className="flex items-center gap-2">
            <Lock className="text-muted-foreground size-3.5" aria-hidden />
            <span className="text-muted-foreground">On file</span>
            <a
              href={`${ORCID_URL_PREFIX}${card.onFile.orcid}`}
              target="_blank"
              rel="noreferrer"
              className={cn(MONO, "hover:underline")}
            >
              {card.onFile.orcid}
            </a>
            <span className={card.onFile.name ? undefined : "text-muted-foreground"}>
              · {card.onFile.name ?? "Name not public"}
            </span>
          </span>
          <span className="text-muted-foreground text-[12.5px]">
            {onFileProvenance(card.onFile)}
          </span>
        </div>
      ) : null}
      <RuledOut card={card} className="mt-2" />
    </div>
  );
  // v3 B2: a decided scholar with nothing left open: who they are, what is on
  // file and what was ruled out.
  if (!best)
    return (
      <div className="flex flex-col px-7 pt-6 pb-5" data-testid={`orcid-queue-card-${card.cwid}`}>
        {header}
      </div>
    );

  return (
    <div className="flex flex-col" data-testid={`orcid-queue-card-${card.cwid}`}>
      <div className="flex flex-wrap items-start justify-between gap-6 px-7 pt-6 pb-5">
        {header}
        <div className="flex w-full max-w-[420px] flex-col gap-3">
          {decided ? (
            <DecisionBlock card={card} auto={auto} confirmed={confirmed} outcomes={outcomes} />
          ) : null}
          <div
            className={cn(
              "border-apollo-border-strong bg-apollo-surface-2 flex flex-col gap-2 rounded-lg border px-4 py-3.5 text-[13.5px] leading-normal",
              decided && "opacity-55",
            )}
            data-testid="orcid-queue-evidence"
          >
            <span className="flex items-center gap-3">
              <span className={EYEBROW}>
                {decided ? "Match evidence before review" : "Match evidence"}
              </span>
              <EvidenceMeter band={best.band} competitor={best.competitor} />
              <TierChip of={best} reason />
            </span>
            <FirstLookNote of={best} />
            <span className="text-[#3a3532]">
              {ranked.length > 1 ? `Best of ${ranked.length} iDs: ` : "From its one iD: "}
              {foundBy(best)}; {fmt(best.shared)} of the {fmt(best.worksTotal)} works on the ORCID
              record are also in ReCiter; name {best.nameAgrees ? "agrees" : "differs"}
              {best.detail?.byline?.total
                ? `; iD printed on ${fmt(best.detail.byline.total)} accepted ${best.detail.byline.total === 1 ? "paper" : "papers"}${bylineBandPapers(best.detail.byline) === 0 ? " (contested)" : ""}`
                : ""}
              .
            </span>
            {card.onFile && !decided ? (
              <span className="text-muted-foreground border-apollo-border border-t pt-2 text-[12.5px]">
                This rates the candidate iD only. The iD on file isn&rsquo;t scored.
              </span>
            ) : null}
            {best.competitor ? (
              <span className="text-apollo-amber flex gap-1.5 text-[12.5px]">
                <ArrowLeftRight className="mt-0.5 size-3 shrink-0" aria-hidden />
                The best iD has a competitor
                {competitorRules(best).length > 0
                  ? ` (rule ${competitorRules(best).join(", ")})`
                  : ""}
                , so this scholar can&rsquo;t reach Strong or be confirmed automatically.
              </span>
            ) : null}
            {runner ? (
              <span className="text-muted-foreground text-[12.5px]">
                Next best is{" "}
                {compare ? tierLabel(runner, true) : ORCID_QUEUE_BAND_LABEL[runner.band]} (
                {fmt(runner.shared)} of{" "}
                {fmt(runner.worksTotal)} ORCID works in ReCiter, name{" "}
                {runner.nameAgrees ? "agrees" : "differs"}).
              </span>
            ) : null}
          </div>
        </div>
      </div>

      {canDecide && !decided && open.length > 0 ? (
        <DecisionBar
          locked={locked}
          target={target!}
          isBest={target === open[0] && ranked.length > 1}
          others={open.length - 1}
          alsoDismiss={alsoDismiss}
          onAlsoDismiss={setAlsoDismiss}
          retire={retire}
          onRetire={setRetire}
          busy={busy}
          onConfirm={() =>
            void onDecide(target!, "confirm", {
              others: alsoDismiss ? open.filter((o) => o.orcid !== target!.orcid) : [],
              retire,
            })
          }
          onDismiss={async () => {
            if (await onDecide(target!, "dismiss")) {
              setOpenId(open.find((o) => o.orcid !== target!.orcid)?.orcid ?? null);
            }
          }}
          onNone={() =>
            void onDecide(open[0]!, "dismiss", { others: open.slice(1), noneOfThese: true })
          }
        />
      ) : null}

      <div className="border-apollo-border overflow-x-auto border-t">
        <div className="min-w-[870px]">
          <div
            className={cn(
              GRID,
              "bg-apollo-surface-2 border-apollo-border text-muted-foreground border-b py-2.5 text-[11.5px] font-semibold tracking-[0.08em] uppercase",
            )}
          >
            <span />
            <span>ORCID iD</span>
            <span>Tier</span>
            <span>Name on ORCID</span>
            <span>Institution</span>
            <span>Shared works</span>
            <span>Found by</span>
          </div>
          {rows.map((r, i) => (
            <CandidateRow
              key={r.orcid}
              card={card}
              row={r}
              isBest={i === 0 && ranked.length > 1 && !r.autoConfirmed}
              isOpen={openId === r.orcid}
              outcome={outcomeOf(r) ?? null}
              onToggle={() => setOpenId(openId === r.orcid ? null : r.orcid)}
              onOpen={(orcid) => setOpenId(orcid)}
              onShared={(shared) => void onDecide(r, "dismiss", { shared })}
              canDecide={canDecide}
              busy={busy}
              pmBaseUrl={pmBaseUrl}
              conflict={conflict}
              onDismiss={async () => {
                if (await onDecide(r, "dismiss")) {
                  const next = open.find((o) => o.orcid !== r.orcid);
                  setOpenId(next?.orcid ?? null);
                }
              }}
            />
          ))}
        </div>
      </div>

      {decided ? (
        <div className="border-apollo-border flex flex-wrap items-center gap-3 border-t px-7 py-4 text-[13.5px]">
          <span className="text-muted-foreground min-w-0 flex-1" data-testid="orcid-queue-resolved">
            {confirmed
              ? `${conflict ? "Replaced with" : "Confirmed"} ${confirmed.orcid}. ${ithaca ? "Stays in Scholars." : "Reaches WCM Identity overnight."}`
              : auto
                ? `${auto.orcid} was confirmed automatically from a verified email.`
                : `All ${plural(rows.length, "candidate iD")} marked Not this person.`}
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
      ) : null}
    </div>
  );
}

/** The one decision bar, at the top of the scholar's panel (sticky under the
 *  console header so it stays in reach while a long works list scrolls). It
 *  acts on the open candidate row, else the best open iD. */
function DecisionBar({
  target,
  isBest,
  others,
  alsoDismiss,
  onAlsoDismiss,
  retire,
  onRetire,
  busy,
  onConfirm,
  onDismiss,
  onNone,
  locked,
}: {
  /** Why Replace is refused for the iD on file, or null. */
  locked: string | null;
  target: OrcidQueueRow;
  isBest: boolean;
  others: number;
  alsoDismiss: boolean;
  onAlsoDismiss: (v: boolean) => void;
  retire: boolean;
  onRetire: (v: boolean) => void;
  busy: boolean;
  onConfirm: () => void;
  onDismiss: () => void;
  onNone: () => void;
}) {
  return (
    <div className="bg-apollo-surface sticky top-[64px] z-10 px-7 pb-4">
      <div
        className="border-apollo-border-strong bg-apollo-surface flex flex-col gap-1.5 rounded-[10px] border px-4 py-3 shadow-[0_1px_3px_rgba(42,36,33,0.06)]"
        data-testid="orcid-queue-decision-bar"
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[13.5px]">
          <span className="text-muted-foreground">
            {isBest ? "Best match" : "Candidate"}{" "}
            <span className={cn(MONO, "text-foreground")} data-testid="orcid-queue-target">
              {target.orcid}
            </span>
          </span>
          {target.state === "conflict" && locked ? (
            <span className="text-muted-foreground" data-testid="orcid-queue-replace-locked">
              {locked}
            </span>
          ) : (
            <Button
              type="button"
              size="sm"
              disabled={busy}
              onClick={onConfirm}
              className="bg-apollo-maroon hover:bg-apollo-maroon-press text-[13px] text-white"
              data-testid="orcid-queue-confirm"
            >
              {target.state === "conflict" ? "Replace with this iD" : "Confirm"}
              <Kbd tone="dark">C</Kbd>
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={onDismiss}
            className="text-destructive hover:bg-apollo-red-tint hover:text-destructive border-apollo-red-tint-border text-[13px] font-normal"
            data-testid="orcid-queue-dismiss"
          >
            Not this person <Kbd>X</Kbd>
          </Button>
          {others > 0 ? (
            <label className="text-muted-foreground flex items-center gap-2 text-[13px]">
              <input
                type="checkbox"
                checked={alsoDismiss}
                onChange={(e) => onAlsoDismiss(e.target.checked)}
                className="accent-apollo-slate size-4"
                data-testid="orcid-queue-also-dismiss"
              />
              Also mark the other {others === 1 ? "iD" : `${others} iDs`}
              <select
                value={retire ? "retire" : "not_me"}
                onChange={(e) => onRetire(e.target.value === "retire")}
                disabled={!alsoDismiss}
                className="border-apollo-border rounded border bg-transparent px-1 py-0.5 text-[13px]"
                data-testid="orcid-queue-others-as"
                aria-label="Mark the other iDs as"
              >
                <option value="not_me">not this person</option>
                <option value="retire">retired: duplicate records of this scholar</option>
              </select>
            </label>
          ) : null}
          <span className="flex-1" />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={onNone}
            className="text-[13px]"
            data-testid="orcid-queue-none"
          >
            None of these <Kbd>N</Kbd>
          </Button>
        </div>
        <span className="text-muted-foreground text-[12.5px]">Moves to the next scholar</span>
      </div>
    </div>
  );
}

function DecisionBlock({
  card,
  auto,
  confirmed,
  outcomes,
}: {
  card: OrcidQueueCard;
  auto: OrcidQueueRow | undefined;
  confirmed: OrcidQueueRow | undefined;
  outcomes: Record<string, Outcome>;
}) {
  const dismissed = card.candidates.filter(
    (r) => outcomes[pairKey(r.cwid, r.orcid)] === "dismissed",
  ).length;
  return (
    <div
      className="border-apollo-slate-tint-border bg-apollo-slate-tint flex flex-col gap-1 rounded-lg border px-4 py-3 text-[13.5px]"
      data-testid="orcid-queue-decision"
    >
      <span className={EYEBROW}>Decision</span>
      <span className="font-semibold">
        {confirmed ? (
          <>
            {confirmed.state === "conflict" ? "Replaced with " : "Confirmed "}
            <span className={MONO}>{confirmed.orcid}</span>
          </>
        ) : auto ? (
          <>
            Confirmed <span className={MONO}>{auto.orcid}</span>
          </>
        ) : (
          "None of the candidates"
        )}
      </span>
      <span className="text-muted-foreground text-[12.5px]">
        {confirmed || !auto
          ? `By you, just now${dismissed > 0 ? ` · ${plural(dismissed, "iD")} marked Not this person` : ""}.`
          : card.onFile?.at
            ? `Automatically, from a verified email on the ORCID record, on ${dateTime(card.onFile.at)}.`
            : "Automatically, from a verified email on the ORCID record."}
      </span>
    </div>
  );
}
