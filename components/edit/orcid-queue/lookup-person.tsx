"use client";

/**
 * The look-up's person card (flag `ORCID_LOOKUP_SEARCH`), beside the list of
 * people: ORCID searched by the person's name, each record with a FIRST LOOK
 * at the evidence and the facts behind it, and a box to check one iD against
 * them. The card's header keeps the row's own "Open in …" action for a person
 * who has something stored.
 *
 * `GET /api/edit/orcid-queue/lookup/person?cwid=` for the card, and the same
 * with `&orcid=` for one record ("Open to check", and the check box). A failed
 * search leaves the check box usable and the rest of the page as it was.
 *
 * Three decisions on a row, when the route says the viewer may decide
 * (`canDecide`). "Not this person" (`canRuleOut`) is the To review card's
 * single dismiss, `POST …/decide { cwid, orcid, decision: "dismiss" }`, and its
 * Undo is `POST …/undo { items: [{ cwid, dismissed: [orcid] }] }`. "Send to the
 * queue" (`canQueue`) is `POST …/decide { cwid, orcid, decision: "queue",
 * alongside? }`: the server reads the record and rates it itself, and is told
 * only which other iDs on the card to test as rivals (`rivalsOf`). Its Undo is
 * `POST …/undo { items: [{ cwid, queued: [orcid] }] }`. "Confirm"
 * (`canConfirm`: only for a person with no iD on file) is `POST …/decide
 * { cwid, orcid, decision: "queue_confirm", alongside? }`: the send, when the
 * pair is not yet a candidate, and the To review confirm, in one transaction.
 * A first look that is not Strong asks once more on the row before it writes:
 * focus goes to the question, Escape cancels it, and focus returns to the row.
 * Its Undo is `POST …/undo { items: [{ cwid, confirmed: orcid, queued? }] }`,
 * with `queued` only when the confirm itself added the pair. The row has
 * its own Undo: the page's toast and Z belong to the To review tab's state.
 * What a decision says is shown in a line under the row, so the table's columns
 * (fixed widths) do not move.
 * A row ruled out here is shown from local state, not re-read: the read
 * replica may not have the write yet. For the same reason Undo puts back the
 * row as it was before, over any read made while it was ruled out, and a read
 * that still says ruled out just after an Undo is not kept.
 * Imports only the pure `@/lib/edit/orcid-lookup` and `orcid-queue`.
 */
import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import { FlagForLibrary } from "@/components/edit/orcid-queue/flag-for-library";
import { errorMessage, postBatch } from "@/components/edit/orcid-queue-api";
import { CARD, CHIP, EYEBROW, fmt, LINK, MONO, tierTone } from "@/components/edit/orcid-queue/shared";
import { Button } from "@/components/ui/button";
import { ORCID_URL_PREFIX } from "@/lib/edit/orcid";
import {
  canConfirm,
  canQueue,
  canRuleOut,
  firstLookRivals,
  ORCID_FIRST_LOOK_NOT_CHECKED,
  ORCID_FIRST_LOOK_RIVAL_SHARED,
  ORCID_LOOKUP_MAX,
  parseLookupQuery,
  rivalsOf,
  type OrcidLookupPerson,
  type OrcidPersonCard,
  type OrcidPersonCheck,
  type OrcidSearchRow,
} from "@/lib/edit/orcid-lookup";
import {
  ORCID_EVIDENCE_REASON,
  ORCID_SURNAME_RULE_LABEL,
  ORCID_UNDO_WINDOW_MS,
  tierLabel,
  workHref,
} from "@/lib/edit/orcid-queue";
import { profilePath } from "@/lib/profile-url";
import { givenNameClash } from "@/lib/names/given-name-clash";
import { cn } from "@/lib/utils";

const DEST_LABEL = {
  review: "Open in To review",
  onfile: "Open in On file",
  nis: "Open in Former and alumni",
} as const;

const HERE_LABEL = {
  on_file: "On file for this person",
  candidate: "In To review for this person",
  ruled_out: "Ruled out for this person",
} as const;
const OTHER_LABEL = {
  on_file: "On file for",
  candidate: "A candidate for",
  ruled_out: "Ruled out for",
} as const;
const OURS_LABEL = {
  wcm: "WCM or Cornell",
  education: "a degree",
  appointment: "an outside appointment",
  identity: "ReCiter Identity",
} as const;

const BUTTON =
  "border-apollo-border-strong bg-apollo-surface rounded-lg border px-3 py-1.5 text-[13px] whitespace-nowrap";

const api = (cwid: string, orcid?: string) =>
  `/api/edit/orcid-queue/lookup/person?cwid=${encodeURIComponent(cwid)}${
    orcid ? `&orcid=${encodeURIComponent(orcid)}` : ""
  }`;

/** How long after an Undo a read saying "ruled out" is taken for replica lag. */
const UNDO_LAG_MS = 60_000;
const without = <T,>(m: Record<string, T>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(m).filter(([k]) => k !== key));

/** How the name on ORCID sits against ours, once the record is read. */
function nameLine(r: OrcidSearchRow): string | null {
  const n = r.facts?.names;
  if (!n) return null;
  if (!n.credit && !n.given && !n.family) return "No public name";
  if (n.givenAgrees && n.surnameRule) return "Agrees";
  if (!n.surnameRule) return "Surname differs";
  return "Given name differs, or is an initial only";
}

function Evidence({ r, rival }: { r: OrcidSearchRow; rival: boolean }) {
  if (r.status === "failed")
    return <span className="text-destructive">Could not read this record just now</span>;
  if (r.status === "deprecated")
    return (
      <span>
        Deprecated iD
        <span className="text-muted-foreground block text-[12.5px]">
          {r.primary ? (
            <>
              ORCID merged it into <span className={MONO}>{r.primary}</span>
            </>
          ) : (
            "ORCID merged it into another record"
          )}
        </span>
      </span>
    );
  if (r.status === "not_found") return <span>No public record under this iD</span>;
  if (r.status === "unread") return <span className="text-muted-foreground">Not read yet</span>;
  if (!r.look)
    return r.nameDiffers ? (
      <span data-testid="orcid-person-unrated">
        Not rated: the name differs
        <span className="text-muted-foreground block text-[12.5px]">
          Neither a given name nor the surname agrees, so the weekly run would not list this record.
        </span>
      </span>
    ) : (
      // Wider than the column on one line: this chip alone may wrap.
      <span
        className={cn(
          CHIP,
          "border-apollo-border bg-apollo-rail inline-block rounded-lg border whitespace-normal",
        )}
        data-testid="orcid-person-ruled-out"
      >
        {HERE_LABEL.ruled_out}
      </span>
    );
  const c = {
    band: rival ? r.look.contested : r.look.band,
    competitor: rival,
    nameAgrees: r.look.nameAgrees,
  };
  const why = ORCID_EVIDENCE_REASON[c.band];
  return (
    <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
      <span className={cn(CHIP, "border", tierTone(c))} data-testid="orcid-person-tier">
        {tierLabel(c, true)}
      </span>
      <span className="text-muted-foreground text-[12px]">First look</span>
      {why ? <span className="text-muted-foreground block w-full text-[12px]">{why}</span> : null}
      {rival ? (
        <span className="text-muted-foreground block w-full text-[12px]" data-testid="orcid-person-rival">
          Another record here shares {ORCID_FIRST_LOOK_RIVAL_SHARED} or more of this person&rsquo;s
          papers: the two compete.
        </span>
      ) : null}
    </span>
  );
}

function Facts({
  r,
  onOpen,
}: {
  r: OrcidSearchRow;
  /** Open another scholar the iD is stored for, in the tab that lists them. */
  onOpen: (dest: "review" | "onfile", cwid: string) => void;
}) {
  const f = r.facts;
  const stored = r.here || r.others.length > 0;
  const rivals = r.others.filter((o) => o.how === "candidate");
  return (
    <div className="grid gap-3 text-[13px]" data-testid={`orcid-person-facts-${r.orcid}`}>
      {stored ? (
        <section>
          <h4 className={cn(EYEBROW, "m-0 mb-1")}>Stored in Scholars</h4>
          <ul className="m-0 list-none p-0">
            {r.here ? <li>{HERE_LABEL[r.here]}</li> : null}
            {r.others.map((o) => (
              <li key={`${o.how}-${o.cwid}`}>
                {OTHER_LABEL[o.how]}{" "}
                {o.name && o.dest ? (
                  <button
                    type="button"
                    className={LINK}
                    onClick={() => onOpen(o.dest!, o.cwid)}
                    aria-label={`Open ${o.name} in ${o.dest === "onfile" ? "On file" : "To review"}`}
                    data-testid={`orcid-person-other-${o.cwid}`}
                  >
                    {o.name}
                  </button>
                ) : (
                  (o.name ?? "a person whose name is not on file")
                )}{" "}
                <span className={cn(MONO, "text-muted-foreground")}>{o.cwid}</span>
                {o.sub ? <span className="text-muted-foreground"> · {o.sub}</span> : null}
              </li>
            ))}
          </ul>
          {rivals.length > 0 ? (
            <p className="text-muted-foreground m-0 mt-1 text-[12.5px]">
              People with the same open iD compete for it: it can be confirmed for only one of them.
            </p>
          ) : null}
        </section>
      ) : null}
      {f ? (
        <>
          <section>
            <h4 className={cn(EYEBROW, "m-0 mb-1")}>Name</h4>
            <p className="m-0">
              On ORCID:{" "}
              {[f.names.credit, [f.names.given, f.names.family].filter(Boolean).join(" ")]
                .filter(Boolean)
                .join(" · ") || "no public name"}
              {f.names.other.length > 0 ? `. Also known as ${f.names.other.join(", ")}` : ""}
            </p>
            <p className="text-muted-foreground m-0">
              {f.names.givenAgrees ? "A full given name agrees" : "No full given name agrees"}
              {" · "}
              {f.names.surnameRule
                ? `Surname: ${ORCID_SURNAME_RULE_LABEL[f.names.surnameRule]}`
                : "The surname differs"}
            </p>
          </section>
          <section>
            <h4 className={cn(EYEBROW, "m-0 mb-1")}>Email and institutions</h4>
            <p className="m-0">
              {f.email
                ? `The record lists ${f.email}, the address we hold, as verified.`
                : "No verified email on the record equals the address we hold."}
              {f.institutionEmail && f.institutionEmail !== f.email
                ? ` A Cornell address is public on it: ${f.institutionEmail}.`
                : ""}
            </p>
            {f.institutions.length === 0 ? (
              <p className="text-muted-foreground m-0">
                No organization on the record matches WCM, Cornell, a degree or an outside
                appointment.
              </p>
            ) : (
              <ul className="m-0 list-none p-0">
                {f.institutions.map((p, i) => (
                  <li key={i}>
                    {p.orcid.name}
                    <span className="text-muted-foreground">
                      {" "}
                      ({p.orcid.kind}
                      {p.orcid.start || p.orcid.end ? `, ${p.orcid.start ?? ""}–${p.orcid.end ?? ""}` : ""}
                      ) matches {OURS_LABEL[p.ours.source]}: {p.ours.name}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section>
            <h4 className={cn(EYEBROW, "m-0 mb-1")}>
              Shared works · {fmt(r.look?.shared ?? f.shared.length)}
            </h4>
            {f.shared.length === 0 ? (
              <p className="text-muted-foreground m-0">
                None of this person&rsquo;s publications is among the {fmt(f.worksTotal)} on the
                record, by PMID or DOI.
              </p>
            ) : (
              <ul className="m-0 list-none p-0">
                {f.shared.map((w) => {
                  const href = workHref(w);
                  return (
                    <li key={w.pmid} className="py-0.5">
                      {href ? (
                        <a href={href} target="_blank" rel="noreferrer" className={LINK}>
                          {w.title ?? `PMID ${w.pmid}`}
                        </a>
                      ) : (
                        (w.title ?? `PMID ${w.pmid}`)
                      )}
                      <span className="text-muted-foreground">
                        {[w.journal, w.year].filter(Boolean).length > 0
                          ? ` · ${[w.journal, w.year].filter(Boolean).join(", ")}`
                          : ""}
                        {" · "}
                        {w.confirmed ? "ReCiter: accepted" : "ReCiter: not accepted"}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
            {r.look && r.look.shared > f.shared.length ? (
              <p className="text-muted-foreground m-0">Showing the first {fmt(f.shared.length)}.</p>
            ) : null}
          </section>
        </>
      ) : null}
    </div>
  );
}

/** Fixed, so a row's cells changing (a rating to "Ruled out", a message under
 *  the row) never moves a column. Institution, the one unlisted column, takes
 *  the rest: 8rem at the table's least width (50rem, below) and all the card
 *  has beyond it. The least width fits the card beside the look-up list at a
 *  1280px window and wider; narrower, the table scrolls sideways. The iD
 *  column holds a 19-character iD and its link on one line. */
const COLUMNS = ["w-[10.75rem]", "w-[8.5rem]", "w-[7.25rem]", "", "w-[5.5rem]", "w-[10rem]"];

/** The card's decisions on its rows: what was decided here, and the calls. */
type Decide = {
  /** The route's `canDecide`. */
  can: boolean;
  /** A write is in flight: every decision control is off. */
  busy: boolean;
  /** iDs ruled out on this card; `undo`: Undo is still offered. */
  ruled: Record<string, { undo: boolean; offFile: boolean }>;
  /** iDs sent to the queue on this card; `undo`: Undo is still offered. */
  queued: Record<string, { undo: boolean }>;
  /** The person has an iD on file, or one was confirmed on this card. */
  onFile: boolean;
  /** The iD confirmed on this card; `undo`: Undo is still offered. */
  confirmed: Record<string, { undo: boolean }>;
  /** The row whose Confirm is waiting for its second step. */
  asking: string | null;
  /** The person's fully resolved name, for the question. */
  who: string;
  /** The person's cwid: "Flag for the library" is about them and the iD. */
  cwid: string;
  errors: Record<string, string>;
  onRuleOut: (orcid: string) => void;
  onUndo: (orcid: string) => void;
  onQueue: (orcid: string) => void;
  onUndoQueue: (orcid: string) => void;
  /** Confirm was pressed; `ask`: the first look is not Strong, so ask first. */
  /** The name on file, null when none; `who` is what a sentence calls them. */
  name: string | null;
  onConfirm: (orcid: string, ask: boolean) => void;
  onCancelConfirm: () => void;
  onUndoConfirm: (orcid: string) => void;
  /** The look-up's own way into the To review tab, for this person. */
  onOpenReview: () => void;
  /** Open another scholar a record is stored for, in the tab that lists them. */
  onOpenOther: (dest: "review" | "onfile", cwid: string) => void;
};

/** The records table. `onRead`: read one record ("Open to check", "Try again"). */
function Records({
  rows,
  rivals,
  label,
  open,
  setOpen,
  onRead,
  reading,
  decide,
}: {
  rows: OrcidSearchRow[];
  /** iDs with a rival record for the same person (`firstLookRivals`). */
  rivals: Set<string>;
  label: string;
  open: Record<string, boolean>;
  setOpen: (orcid: string, v: boolean) => void;
  onRead: (orcid: string) => void;
  reading: string | null;
  decide: Decide;
}) {
  const askId = useId();
  const table = useRef<HTMLTableElement>(null);
  /** The row whose question was last open in this table. */
  const asked = useRef<string | null>(null);
  // Focus follows the question: to it when it opens (the Confirm that opened it
  // is off meanwhile), and, when it closes, back to the row's Confirm, or to
  // the Undo of a confirm that went through.
  useEffect(() => {
    const find = (sel: string) => table.current?.querySelector<HTMLElement>(sel);
    if (decide.asking) {
      const ask = find("[data-confirm-ask]");
      if (!ask) return;
      asked.current = decide.asking;
      if (!ask.contains(document.activeElement)) ask.focus();
    } else if (asked.current && !decide.busy) {
      const row = `[data-row="${asked.current}"]`;
      asked.current = null;
      // Only when the question took the focus away with it, not from elsewhere.
      const at = document.activeElement;
      if (at && at !== document.body) return;
      (find(`${row} [data-confirm]`) ?? find(`${row} [data-confirm-undo]`))?.focus();
    }
  }, [decide.asking, decide.busy]);
  const th = cn(EYEBROW, "px-2 py-2 text-left font-semibold first:pl-3 last:pr-3");
  const td = "px-2 py-2.5 align-top first:pl-3 last:pr-3";
  return (
    <div className="overflow-x-auto">
      <table
        ref={table}
        className="w-full min-w-[50rem] table-fixed border-collapse text-[13px]"
        aria-label={label}
      >
        <colgroup>
          {COLUMNS.map((w, i) => (
            <col key={i} className={w || undefined} />
          ))}
        </colgroup>
        <thead>
          <tr className="border-apollo-border border-b">
            <th scope="col" className={th}>ORCID iD</th>
            <th scope="col" className={th}>Evidence</th>
            <th scope="col" className={th}>Name on ORCID</th>
            <th scope="col" className={th}>Institution</th>
            <th scope="col" className={th}>Shared works</th>
            <th scope="col" className={th}>
              <span className="sr-only">Facts and decision</span>
            </th>
          </tr>
        </thead>
        {/* One body per record: its row, what a decision said, and its facts. */}
        {rows.map((r) => {
            const isOpen = !!open[r.orcid];
            const expandable = r.facts !== null || r.here !== null || r.others.length > 0;
            const line = nameLine(r);
            const done = decide.ruled[r.orcid];
            // Ruled out since: the row says that, and the queue line waits.
            const kept = done ? undefined : decide.confirmed[r.orcid];
            const sent = done || kept ? undefined : decide.queued[r.orcid];
            const failed = decide.errors[r.orcid];
            const rival = rivals.has(r.orcid);
            // The label the row shows: anything but Strong is asked about first.
            const label = r.look
              ? tierLabel(
                  {
                    band: rival ? r.look.contested : r.look.band,
                    competitor: rival,
                    nameAgrees: r.look.nameAgrees,
                  },
                  true,
                )
              : null;
            const names = r.facts?.names;
            const clash =
              names && !names.givenAgrees && r.look?.band !== "email_verified"
                ? givenNameClash([decide.name], names.given)
                : null;
            const asking = decide.asking === r.orcid && label !== null;
            return (
              <tbody key={r.orcid} data-row={r.orcid} data-testid={`orcid-person-row-${r.orcid}`}>
                <tr className="border-apollo-border border-t">
                  <td className={td}>
                    <span className="whitespace-nowrap">
                      <span className={MONO}>{r.orcid}</span>{" "}
                      <a
                        href={`${ORCID_URL_PREFIX}${r.orcid}`}
                        target="_blank"
                        rel="noreferrer"
                        className={LINK}
                        aria-label={`Open ORCID record ${r.orcid} in a new tab`}
                      >
                        ↗
                      </a>
                    </span>
                    {r.here && (r.look || r.status !== "read") ? (
                      <span className="text-muted-foreground block text-[12px]">{HERE_LABEL[r.here]}</span>
                    ) : null}
                    {r.others.length > 0 ? (
                      <span className="text-muted-foreground block text-[12px]">
                        Also stored for someone else
                      </span>
                    ) : null}
                    {r.heldOutside ? (
                      <span
                        className="text-muted-foreground block text-[12px]"
                        data-testid="orcid-person-held-outside"
                      >
                        On file for someone outside your units
                      </span>
                    ) : null}
                  </td>
                  <td className={td}>
                    <Evidence r={r} rival={rival} />
                  </td>
                  <td className={td}>
                    {r.name ??
                      (r.status === "read" || r.status === "unread" ? (
                        <span className="text-muted-foreground">No public name</span>
                      ) : null)}
                    {line && r.name ? (
                      <span className="text-muted-foreground block text-[12px]">{line}</span>
                    ) : null}
                  </td>
                  <td className={td}>
                    {r.institutions.length === 0 ? (
                      <span className="text-muted-foreground">
                        {r.status === "read" || r.status === "unread" ? "None public" : ""}
                      </span>
                    ) : (
                      r.institutions.map((i) => (
                        <span key={i} className="block">
                          {i}
                        </span>
                      ))
                    )}
                  </td>
                  <td className={td}>
                    {r.facts ? (
                      <button
                        type="button"
                        className={cn(LINK, "whitespace-nowrap")}
                        onClick={() => setOpen(r.orcid, true)}
                        aria-label={`${fmt(r.look?.shared ?? r.facts.shared.length)} shared of ${fmt(r.facts.worksTotal)} works on the record: show them`}
                        data-testid="orcid-person-shared"
                      >
                        <b>{fmt(r.look?.shared ?? r.facts.shared.length)}</b> of {fmt(r.facts.worksTotal)}
                      </button>
                    ) : null}
                  </td>
                  <td className={cn(td, "text-right")}>
                    <div className="flex flex-col items-end gap-1.5">
                    {r.status === "unread" || r.status === "failed" ? (
                      <button
                        type="button"
                        className={BUTTON}
                        disabled={reading === r.orcid}
                        onClick={() => onRead(r.orcid)}
                        data-testid="orcid-person-read"
                      >
                        {reading === r.orcid
                          ? "Reading…"
                          : r.status === "failed"
                            ? "Try again"
                            : "Open to check"}
                      </button>
                    ) : expandable ? (
                      <button
                        type="button"
                        className={cn(LINK, "whitespace-nowrap")}
                        aria-expanded={isOpen}
                        onClick={() => setOpen(r.orcid, !isOpen)}
                        data-testid="orcid-person-toggle"
                      >
                        {isOpen ? "Close ▴" : "Open ▾"}
                      </button>
                    ) : null}
                    </div>
                  </td>
                </tr>
                {/* The decisions sit on one line under the row: the last column
                    cannot hold three buttons side by side at a 1280px window. */}
                {decide.can &&
                (canConfirm(r, decide.onFile) ||
                  canQueue(r) ||
                  canRuleOut(r) ||
                  (r.heldOutside && r.here !== "ruled_out")) ? (
                  <tr>
                    <td colSpan={6} className="px-3 pt-0 pb-2.5">
                      <div
                        className="flex flex-wrap items-center justify-end gap-1.5"
                        data-testid="orcid-person-actions"
                      >
                        {decide.can && canConfirm(r, decide.onFile) ? (
                          <Button
                            type="button"
                            size="sm"
                            disabled={decide.busy || asking}
                            onClick={() => decide.onConfirm(r.orcid, label !== "Strong" || clash !== null)}
                            aria-label={`Confirm for ${decide.who}: ORCID iD ${r.orcid}`}
                            className="text-[13px] font-normal"
                            data-confirm
                            data-testid="orcid-person-confirm"
                          >
                            Confirm
                          </Button>
                        ) : null}
                        {decide.can && canQueue(r) ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={decide.busy}
                            onClick={() => decide.onQueue(r.orcid)}
                            aria-label={`Send to the queue: ORCID iD ${r.orcid}`}
                            className="text-[13px] font-normal"
                            data-testid="orcid-person-queue"
                          >
                            Send to the queue
                          </Button>
                        ) : null}
                        {decide.can && canRuleOut(r) ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={decide.busy}
                            onClick={() => decide.onRuleOut(r.orcid)}
                            aria-label={`Not this person: ORCID iD ${r.orcid}`}
                            className="text-destructive hover:bg-apollo-red-tint hover:text-destructive border-apollo-red-tint-border text-[13px] font-normal"
                            data-testid="orcid-person-reject"
                          >
                            Not this person
                          </Button>
                        ) : null}
                        {r.heldOutside && r.here !== "ruled_out" ? (
                          <FlagForLibrary cwid={decide.cwid} orcid={r.orcid} />
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ) : null}
                {done || kept || sent || asking || failed ? (
                  <tr>
                    <td colSpan={6} className="px-3 pt-0 pb-2.5 text-right text-[12.5px]">
                      {asking ? (
                        <span
                          role="group"
                          aria-labelledby={askId}
                          tabIndex={-1}
                          onKeyDown={(e) => {
                            if (e.key !== "Escape" || decide.busy) return;
                            e.stopPropagation();
                            decide.onCancelConfirm();
                          }}
                          className="rounded-sm outline-offset-4"
                          data-confirm-ask
                          data-testid="orcid-person-confirm-ask"
                        >
                          <span id={askId}>
                            Confirm this iD for {decide.who}? The first look rates it {label}.
                            {clash ? (
                              <span className="text-apollo-amber" data-testid="orcid-person-name-clash">
                                {" "}
                                The first name differs: {clash.theirs} on ORCID, {clash.ours} here.
                              </span>
                            ) : null}
                          </span>{" "}
                          <Button
                            type="button"
                            size="sm"
                            disabled={decide.busy}
                            onClick={() => decide.onConfirm(r.orcid, false)}
                            className="ml-1 text-[13px] font-normal"
                            data-testid="orcid-person-confirm-yes"
                          >
                            Confirm
                          </Button>{" "}
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={decide.busy}
                            onClick={decide.onCancelConfirm}
                            className="text-[13px] font-normal"
                            data-testid="orcid-person-confirm-cancel"
                          >
                            Cancel
                          </Button>
                        </span>
                      ) : null}
                      {kept ? (
                        <span
                          className="text-muted-foreground"
                          role="status"
                          data-testid="orcid-person-confirmed"
                        >
                          On file · confirmed just now.
                          {kept.undo ? (
                            <>
                              {" "}
                              <button
                                type="button"
                                className={LINK}
                                disabled={decide.busy}
                                onClick={() => decide.onUndoConfirm(r.orcid)}
                                aria-label={`Undo Confirm for ORCID iD ${r.orcid}`}
                                data-confirm-undo
                                data-testid="orcid-person-confirm-undo"
                              >
                                Undo
                              </button>
                            </>
                          ) : null}
                        </span>
                      ) : null}
                      {done ? (
                        <span
                          className="text-muted-foreground"
                          role="status"
                          data-testid="orcid-person-rejected"
                        >
                          Marked not this person.{" "}
                          {done.offFile ? "The iD is off file. " : null}It won&rsquo;t be suggested
                          again.{" "}
                          {done.undo ? (
                            <button
                              type="button"
                              className={LINK}
                              disabled={decide.busy}
                              onClick={() => decide.onUndo(r.orcid)}
                              aria-label={`Undo Not this person for ORCID iD ${r.orcid}`}
                              data-testid="orcid-person-undo"
                            >
                              Undo
                            </button>
                          ) : null}
                        </span>
                      ) : null}
                      {sent ? (
                        <span
                          className="text-muted-foreground"
                          role="status"
                          data-testid="orcid-person-queued"
                        >
                          In the queue · added just now.{" "}
                          <button
                            type="button"
                            className={LINK}
                            onClick={decide.onOpenReview}
                            aria-label={`Open in To review: ORCID iD ${r.orcid}`}
                            data-testid="orcid-person-queued-open"
                          >
                            Open in To review
                          </button>
                          {sent.undo ? (
                            <>
                              {" · "}
                              <button
                                type="button"
                                className={LINK}
                                disabled={decide.busy}
                                onClick={() => decide.onUndoQueue(r.orcid)}
                                aria-label={`Undo Send to the queue for ORCID iD ${r.orcid}`}
                                data-testid="orcid-person-queue-undo"
                              >
                                Undo
                              </button>
                            </>
                          ) : null}
                        </span>
                      ) : null}
                      {failed ? (
                        <span
                          className={cn("text-destructive", (done || kept || sent || asking) && "ml-2")}
                          role="alert"
                          data-testid="orcid-person-row-error"
                        >
                          {failed}
                        </span>
                      ) : null}
                    </td>
                  </tr>
                ) : null}
                {isOpen && expandable ? (
                  <tr>
                    <td colSpan={6} className="bg-apollo-rail px-4 py-3">
                      <Facts r={r} onOpen={decide.onOpenOther} />
                    </td>
                  </tr>
                ) : null}
              </tbody>
            );
          })}
      </table>
    </div>
  );
}

export function OrcidLookupPersonCard({
  p,
  onOpen,
  onChanged,
}: {
  /** The person's row in the look-up list: name, department, status, action. */
  p: OrcidLookupPerson;
  onOpen: (dest: "review" | "onfile" | "nis", cwid: string) => void;
  /** A decision or an Undo here went through: the To review tab's list and its
   *  card for this person are behind, and the page re-reads them on the way out. */
  onChanged?: (cwid: string) => void;
}) {
  const inputId = useId();
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ key: string; card: OrcidPersonCard | "error" } | null>(null);
  /** Rows read after the card loaded, by iD: they replace the card's own. */
  const [read, setRead] = useState<Record<string, OrcidSearchRow>>({});
  const [checked, setChecked] = useState<string[]>([]);
  const [open, setOpenMap] = useState<Record<string, boolean>>({});
  const [reading, setReading] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [checkError, setCheckError] = useState<string | null>(null);
  /** `canDecide` from a check, for a card whose own load failed. */
  const [checkMay, setCheckMay] = useState(false);
  /** iDs marked Not this person here; `at` ties each to its Undo timer, and
   *  `before` is the row's later read, if any, as it was when it was marked. */
  const [ruled, setRuled] = useState<
    Record<string, { undo: boolean; offFile: boolean; at: number; before?: OrcidSearchRow }>
  >({});
  /** When each iD's rule-out was undone here: the replica may lag behind it. */
  const undone = useRef<Record<string, number>>({});
  /** iDs sent to the queue here; `at` ties each to its Undo timer. */
  const [queued, setQueued] = useState<Record<string, { undo: boolean; at: number }>>({});
  /** When each iD's Send to the queue was undone here, for the same lag. */
  const unqueued = useRef<Record<string, number>>({});
  /** The iD confirmed here; `queued`: the confirm itself added the pair to the
   *  queue, so its Undo takes that back too. `was`: what the row said before. */
  const [confirmed, setConfirmed] = useState<
    Record<string, { undo: boolean; at: number; queued: boolean; was: OrcidSearchRow["here"] }>
  >({});
  /** When each iD's Confirm was undone here, for the same lag. */
  const unconfirmed = useRef<Record<string, number>>({});
  /** The row whose Confirm waits for its second step. */
  const [asking, setAsking] = useState<string | null>(null);
  /** `onFile` from a check, for a card whose own load failed. */
  const [checkOnFile, setCheckOnFile] = useState(false);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [writing, setWriting] = useState(false);
  /** Set before the first await, so a second click in the same tick is dropped. */
  const inFlight = useRef(false);
  const timers = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const key = `${p.cwid}|${attempt}`;
  useEffect(() => {
    let live = true;
    fetch(api(p.cwid))
      .then(async (res) => {
        const card = res.ok ? ((await res.json()) as OrcidPersonCard) : "error";
        if (live) setState({ key, card });
      })
      .catch(() => live && setState({ key, card: "error" }));
    return () => {
      live = false;
    };
  }, [p.cwid, key]);
  const card = state?.key === key ? state.card : null;

  const setOpen = useCallback(
    (orcid: string, v: boolean) => setOpenMap((m) => ({ ...m, [orcid]: v })),
    [],
  );
  /** Reads one record against the person; true when the route answered. */
  const readOne = useCallback(
    async (orcid: string): Promise<boolean> => {
      setReading(orcid);
      try {
        const res = await fetch(api(p.cwid, orcid));
        if (!res.ok) return false;
        const { row, canDecide, onFile } = (await res.json()) as OrcidPersonCheck;
        setCheckMay(canDecide);
        // A Confirm undone here and still read as on file: the replica is behind.
        if (Date.now() - Math.max(0, ...Object.values(unconfirmed.current)) < UNDO_LAG_MS) {
          if (row.here === "on_file") return false;
        } else setCheckOnFile(onFile);
        // Just undone here and still read as ruled out: the replica is behind.
        const lag = Date.now() - (undone.current[row.orcid] ?? 0) < UNDO_LAG_MS;
        if (lag && row.here === "ruled_out") return false;
        // The same for a Send to the queue undone here.
        if (
          row.here === "candidate" &&
          Date.now() - (unqueued.current[row.orcid] ?? 0) < UNDO_LAG_MS
        )
          return false;
        setRead((m) => ({ ...m, [row.orcid]: row }));
        setOpen(row.orcid, row.status === "read");
        return true;
      } catch {
        return false;
      } finally {
        setReading(null);
      }
    },
    [p.cwid, setOpen],
  );

  /** One write at a time; `run` answers the row's error, or null when it went through. */
  const write = async (orcid: string, run: () => Promise<string | null>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setWriting(true);
    setRowErrors((m) => without(m, orcid));
    const failed = await run();
    // A question stays up, its buttons off, until its write has answered.
    setAsking(null);
    if (failed) setRowErrors((m) => ({ ...m, [orcid]: failed }));
    else onChanged?.(p.cwid);
    inFlight.current = false;
    setWriting(false);
  };
  const endUndo = (orcid: string, at: number) =>
    setRuled((m) => (m[orcid]?.at === at ? { ...m, [orcid]: { ...m[orcid]!, undo: false } } : m));
  const ruleOut = (orcid: string) =>
    write(orcid, async () => {
      try {
        const res = await fetch("/api/edit/orcid-queue/decide", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ cwid: p.cwid, orcid, decision: "dismiss" }),
        });
        const data = (await res.json().catch(() => null)) as {
          error?: string;
          undid?: boolean;
        } | null;
        if (!res.ok) return errorMessage(res.status, data?.error);
        // An iD that turned out to be on file by verified email came off file:
        // the undo route does not put it back, so Undo is not offered.
        const offFile = data?.undid === true;
        const at = Date.now();
        setRuled((m) => ({ ...m, [orcid]: { undo: !offFile, offFile, at, before: read[orcid] } }));
        if (!offFile) timers.current.push(setTimeout(() => endUndo(orcid, at), ORCID_UNDO_WINDOW_MS));
        return null;
      } catch {
        return errorMessage(0, undefined);
      }
    });
  const undo = (orcid: string) =>
    write(orcid, async () => {
      const r = await postBatch<{ cwid: string; ok: boolean; code?: string }>(
        "/api/edit/orcid-queue/undo",
        { items: [{ cwid: p.cwid, dismissed: [orcid] }] },
      );
      if (!r.ok) return r.message;
      const [item] = r.results;
      if (!item?.ok) {
        // Refused for good (too old, or changed since): stop offering it. Any
        // other refusal (a failed write) can be tried again.
        if (item?.code === "undo_expired" || item?.code === "state_changed")
          setRuled((m) => (m[orcid] ? { ...m, [orcid]: { ...m[orcid]!, undo: false } } : m));
        return errorMessage(409, item?.code);
      }
      // A read made while it was ruled out says ruled out and has no rating:
      // the row goes back to what it was before.
      const before = ruled[orcid]?.before;
      setRead((m) =>
        m[orcid]?.here !== "ruled_out" ? m : before ? { ...m, [orcid]: before } : without(m, orcid),
      );
      undone.current[orcid] = Date.now();
      setRuled((m) => without(m, orcid));
      return null;
    });
  /** A record ruled out here reads as a stored ruled-out one: not rated, no
   *  rival. One confirmed here reads as the iD on file, and one sent to the
   *  queue here as the open candidate it now is. */
  const asDecided = (r: OrcidSearchRow): OrcidSearchRow =>
    ruled[r.orcid]
      ? { ...r, here: "ruled_out", look: null, nameDiffers: undefined }
      : confirmed[r.orcid]
        ? { ...r, here: "on_file" }
        : queued[r.orcid] && r.here === null
          ? { ...r, here: "candidate" }
          : r;

  const listed = card && card !== "error" && card.search.state === "ok" ? card.search : null;
  // A row read later keeps how the search found it, and, when ORCID did not
  // hand the record over, the name and institutions the search gave.
  const rows = (listed?.rows ?? [])
    .map((r) => {
      const now = read[r.orcid];
      if (!now) return r;
      return now.status === "read"
        ? { ...now, affiliated: r.affiliated }
        : { ...now, affiliated: r.affiliated, name: r.name, institutions: r.institutions };
    })
    .map(asDecided);
  const inList = new Set(rows.map((r) => r.orcid));
  const checkedRows = checked
    .filter((o) => !inList.has(o) && read[o])
    .map((o) => asDecided(read[o]!));
  // Two records of one person compete, wherever on the card each is shown.
  const rivals = firstLookRivals([...rows, ...checkedRows]);

  const sendToQueue = (orcid: string) =>
    write(orcid, async () => {
      try {
        const alongside = rivalsOf([...rows, ...checkedRows], orcid);
        const res = await fetch("/api/edit/orcid-queue/decide", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            cwid: p.cwid,
            orcid,
            decision: "queue",
            ...(alongside.length > 0 ? { alongside } : {}),
          }),
        });
        const data = (await res.json().catch(() => null)) as {
          error?: string;
          already?: boolean;
        } | null;
        if (!res.ok)
          return data?.error === "dismissed"
            ? "This iD was ruled out for this person. Undo that first."
            : errorMessage(res.status, data?.error);
        // Already there from an earlier add: nothing was written, nothing to undo.
        const mine = data?.already !== true;
        const at = Date.now();
        setQueued((m) => ({ ...m, [orcid]: { undo: mine, at } }));
        if (mine)
          timers.current.push(
            setTimeout(
              () =>
                setQueued((m) =>
                  m[orcid]?.at === at ? { ...m, [orcid]: { ...m[orcid]!, undo: false } } : m,
                ),
              ORCID_UNDO_WINDOW_MS,
            ),
          );
        return null;
      } catch {
        return errorMessage(0, undefined);
      }
    });
  const undoQueue = (orcid: string) =>
    write(orcid, async () => {
      const r = await postBatch<{ cwid: string; ok: boolean; code?: string }>(
        "/api/edit/orcid-queue/undo",
        { items: [{ cwid: p.cwid, queued: [orcid] }] },
      );
      if (!r.ok) return r.message;
      const [item] = r.results;
      if (!item?.ok) {
        if (item?.code === "undo_expired" || item?.code === "state_changed")
          setQueued((m) => (m[orcid] ? { ...m, [orcid]: { ...m[orcid]!, undo: false } } : m));
        return errorMessage(409, item?.code);
      }
      // A read made while it was in the queue says so: it is not any more.
      setRead((m) =>
        m[orcid]?.here === "candidate" ? { ...m, [orcid]: { ...m[orcid]!, here: null } } : m,
      );
      unqueued.current[orcid] = Date.now();
      setQueued((m) => without(m, orcid));
      return null;
    });
  const confirm = (orcid: string) =>
    write(orcid, async () => {
      try {
        const all = [...rows, ...checkedRows];
        const alongside = rivalsOf(all, orcid);
        const res = await fetch("/api/edit/orcid-queue/decide", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            cwid: p.cwid,
            orcid,
            decision: "queue_confirm",
            ...(alongside.length > 0 ? { alongside } : {}),
          }),
        });
        const data = (await res.json().catch(() => null)) as {
          error?: string;
          queued?: boolean;
        } | null;
        if (!res.ok)
          return data?.error === "on_file_differs"
            ? "This person now has a different iD on file. Send this one to the queue and decide it in To review."
            : data?.error === "name_differs"
              ? "The name on this ORCID record differs from this person's, so it can't be confirmed here."
              : data?.error === "orcid_unavailable"
                ? "ORCID did not answer just now, so nothing was confirmed. Try again."
                : errorMessage(res.status, data?.error);
        const at = Date.now();
        const was = all.find((r) => r.orcid === orcid)?.here ?? null;
        setConfirmed((m) => ({
          ...m,
          [orcid]: { undo: true, at, queued: data?.queued === true, was },
        }));
        timers.current.push(
          setTimeout(
            () =>
              setConfirmed((m) =>
                m[orcid]?.at === at ? { ...m, [orcid]: { ...m[orcid]!, undo: false } } : m,
              ),
            ORCID_UNDO_WINDOW_MS,
          ),
        );
        return null;
      } catch {
        return errorMessage(0, undefined);
      }
    });
  const undoConfirm = (orcid: string) =>
    write(orcid, async () => {
      const mine = confirmed[orcid];
      if (!mine) return null;
      const r = await postBatch<{ cwid: string; ok: boolean; code?: string }>(
        "/api/edit/orcid-queue/undo",
        {
          items: [{ cwid: p.cwid, confirmed: orcid, ...(mine.queued ? { queued: [orcid] } : {}) }],
        },
      );
      if (!r.ok) return r.message;
      const [item] = r.results;
      if (!item?.ok) {
        if (item?.code === "undo_expired" || item?.code === "state_changed")
          setConfirmed((m) => (m[orcid] ? { ...m, [orcid]: { ...m[orcid]!, undo: false } } : m));
        return errorMessage(409, item?.code);
      }
      // A read made while it was on file says so: the row is as it was before.
      setRead((m) =>
        m[orcid]?.here === "on_file" ? { ...m, [orcid]: { ...m[orcid]!, here: mine.was } } : m,
      );
      unconfirmed.current[orcid] = Date.now();
      setCheckOnFile(false);
      if (mine.queued) unqueued.current[orcid] = Date.now();
      setConfirmed((m) => without(m, orcid));
      return null;
    });
  const confirmedHere = Object.keys(confirmed).length > 0;
  const who = p.name ?? "this person";
  const decide: Decide = {
    can: card && card !== "error" ? card.canDecide : checkMay,
    busy: writing,
    ruled,
    queued,
    onFile: confirmedHere || (card && card !== "error" ? card.onFile : checkOnFile),
    confirmed,
    asking,
    who,
    name: p.name,
    onConfirm: (orcid, ask) => (ask ? setAsking(orcid) : void confirm(orcid)),
    onCancelConfirm: () => setAsking(null),
    onUndoConfirm: (orcid) => void undoConfirm(orcid),
    errors: rowErrors,
    onRuleOut: (orcid) => void ruleOut(orcid),
    onUndo: (orcid) => void undo(orcid),
    onQueue: (orcid) => void sendToQueue(orcid),
    onUndoQueue: (orcid) => void undoQueue(orcid),
    onOpenReview: () => onOpen("review", p.cwid),
    cwid: p.cwid,
    onOpenOther: onOpen,
  };

  const check = async () => {
    const parsed = parseLookupQuery(text);
    if (parsed.kind !== "orcid") {
      setCheckError("Enter an ORCID iD or an orcid.org link.");
      return;
    }
    setCheckError(null);
    if (await readOne(parsed.orcid)) {
      setChecked((c) => [parsed.orcid, ...c.filter((o) => o !== parsed.orcid)]);
      setText("");
    } else setCheckError("We couldn’t check that iD just now. Try again.");
  };

  const heard =
    card === null
      ? "Searching ORCID…"
      : card === "error"
        ? ""
        : card.search.state === "failed"
          ? "ORCID did not answer."
          : card.search.state === "no_name"
            ? "ORCID was not searched: no full name is on file."
            : `${fmt(rows.length)} ORCID ${rows.length === 1 ? "record" : "records"} listed for ${who}`;

  return (
    <section
      className={cn(CARD, "min-w-0")}
      aria-label={p.name ?? "Person"}
      data-testid="orcid-person-card"
    >
      <p className="sr-only" role="status" data-testid="orcid-person-heard">
        {heard}
      </p>
      <div className="border-apollo-border flex flex-wrap items-start gap-x-6 gap-y-2 border-b px-5 py-4">
        <div className="min-w-0 flex-1">
          {p.sub ? <span className={cn(EYEBROW, "block")}>{p.sub}</span> : null}
          <h2 className="m-0 font-serif text-[22px] leading-tight font-normal">
            {p.name ?? <span className="text-muted-foreground">Name not on file</span>}
          </h2>
          {card && card !== "error" && card.title ? (
            <span className="block text-[14px]">{card.title}</span>
          ) : null}
          <span className="text-muted-foreground block text-[13px]">
            CWID <span className={cn(MONO, "text-foreground")}>{p.cwid}</span>
            {card && card !== "error" && card.slug ? (
              <>
                {" · "}
                <Link href={profilePath(card.slug)} prefetch={false} className={LINK} target="_blank">
                  View profile ↗
                </Link>
              </>
            ) : null}
          </span>
        </div>
        <div className="flex flex-col items-end gap-2">
          <span className="text-[13px]" data-testid="orcid-person-status">
            {confirmedHere ? "iD on file · confirmed just now" : p.status}
          </span>
          {/* Just confirmed here: the action follows the list once it is re-read. */}
          {p.dest && p.dest !== "none" && (!confirmedHere || p.dest === "onfile") ? (
            <button
              type="button"
              className={BUTTON}
              onClick={() => onOpen(p.dest as "review" | "onfile" | "nis", p.cwid)}
              data-testid="orcid-person-open"
            >
              {DEST_LABEL[p.dest]}
            </button>
          ) : null}
        </div>
      </div>

      {card === null ? (
        <p className="text-muted-foreground m-0 px-5 py-4 text-[14px]" aria-hidden>
          Searching ORCID…
        </p>
      ) : card === "error" || card.search.state === "failed" ? (
        <div className="px-5 py-4" role="alert" data-testid="orcid-person-failed">
          <p className="text-destructive m-0 text-[14px]">
            {card === "error"
              ? "We couldn’t load this person’s ORCID search."
              : "ORCID did not answer just now, so the search by name could not run."}{" "}
            You can still check a specific iD below.
          </p>
          <button
            type="button"
            className={cn(BUTTON, "mt-2")}
            onClick={() => setAttempt((n) => n + 1)}
            data-testid="orcid-person-retry"
          >
            Search again
          </button>
        </div>
      ) : card.search.state === "no_name" ? (
        <p className="m-0 px-5 py-4 text-[14px]" data-testid="orcid-person-no-name">
          ORCID was not searched by name: the names we hold for this person have no full given name
          with a family name. You can still check a specific iD below.
        </p>
      ) : (
        <>
          <div className="px-5 pt-4 pb-2">
            <h3 className={cn(EYEBROW, "m-0")} data-testid="orcid-person-count">
              ORCID records that could be them · {fmt(rows.length)}
            </h3>
            <p className="text-muted-foreground m-0 mt-1 text-[12.5px]">
              Searched ORCID just now by name, with and without a Cornell affiliation.
            </p>
            <p className="text-muted-foreground m-0 text-[12.5px]" data-testid="orcid-person-not-checked">
              {ORCID_FIRST_LOOK_NOT_CHECKED}
            </p>
            {listed && listed.total > rows.length ? (
              <p className="m-0 mt-1 text-[12.5px]" data-testid="orcid-person-capped">
                Showing {fmt(rows.length)} of {fmt(listed.total)} records ORCID returned, those with
                a Cornell affiliation first.
              </p>
            ) : null}
            {listed?.incomplete ? (
              <p className="m-0 mt-1 text-[12.5px]" data-testid="orcid-person-incomplete">
                ORCID did not answer every search, so this list may be short.
              </p>
            ) : null}
          </div>
          {rows.length === 0 ? (
            <p className="m-0 px-5 pb-3 text-[14px]" data-testid="orcid-person-empty">
              ORCID returned no record under this name.
            </p>
          ) : (
            <Records
              rows={rows}
              rivals={rivals}
              label="ORCID records that could be this person"
              open={open}
              setOpen={setOpen}
              onRead={readOne}
              reading={reading}
              decide={decide}
            />
          )}
        </>
      )}

      <div className="border-apollo-border border-t px-5 py-4">
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void check();
          }}
        >
          <label htmlFor={inputId} className="text-[13px]">
            Not listed? Check a specific iD against them:
          </label>
          <input
            id={inputId}
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={ORCID_LOOKUP_MAX}
            placeholder="0000-0000-0000-0000"
            className={cn(MONO, "border-apollo-border-strong h-8 w-[23ch] rounded-lg border px-2")}
            data-testid="orcid-person-check-input"
          />
          <button
            type="submit"
            className={BUTTON}
            disabled={reading !== null}
            data-testid="orcid-person-check"
          >
            Check
          </button>
        </form>
        {checkError ? (
          <p className="text-destructive m-0 mt-1.5 text-[13px]" role="alert" data-testid="orcid-person-check-error">
            {checkError}
          </p>
        ) : null}
        {checkedRows.length > 0 ? (
          // The card's full width, as the table above has.
          <div className="-mx-5 mt-3" data-testid="orcid-person-checked">
            <Records
              rows={checkedRows}
              rivals={rivals}
              label="iDs checked against this person"
              open={open}
              setOpen={setOpen}
              onRead={readOne}
              reading={reading}
              decide={decide}
            />
          </div>
        ) : null}
      </div>
    </section>
  );
}
