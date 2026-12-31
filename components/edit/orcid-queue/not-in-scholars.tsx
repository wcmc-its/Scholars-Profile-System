"use client";

/**
 * The ORCID queue's "Former and alumni" tab (mode `nis`): ORCID records
 * name-matched to one former trainee or someone who left, with no Scholars
 * profile, each with its weekly rating and the facts behind it. With `decide`
 * (`ORCID_NOT_IN_SCHOLARS_DECIDE`, a librarian or unit admin), each row has
 * Confirm and Not them, and Undo for 15 minutes after
 * (`POST /api/edit/orcid-queue/not-in-scholars/decide`). A row decided before
 * this visit is not listed; one decided during it stays, with its Undo.
 *
 * With `bulk` (a librarian), rows ready for it (`bulkReadyNotInScholars`) have a
 * tick box, and the bar above the table confirms the ticked ones together
 * (`POST …/not-in-scholars/bulk-confirm`, in chunks), with one Undo for them all.
 *
 * Every row loads once (`GET /api/edit/orcid-queue/not-in-scholars`); the Rating
 * and Who filters, the sort (Strong first, then most shared papers) and the
 * grouping of one person's several iDs run here. Every count is of matches, one
 * person with one iD. Imports only the pure `@/lib/edit/orcid-not-in-scholars`.
 */
import { Fragment, useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { postBatch } from "@/components/edit/orcid-queue-api";
import { CARD, CHIP, EYEBROW, fmt, LINK, MONO } from "@/components/edit/orcid-queue/shared";
import { PubTitle } from "@/components/publication/pub-html";
import { ORCID_URL_PREFIX } from "@/lib/edit/orcid";
import { ORCID_BULK_MAX } from "@/lib/edit/orcid-queue";
import {
  bulkReadyNotInScholars,
  compareNotInScholars,
  matchesNotInScholarsFilter,
  notInScholarsWhoLine,
  ORCID_PERSON_BAND_LABEL,
  ORCID_PERSON_BANDS,
  ORCID_PERSON_KIND_GROUP_LABEL,
  ORCID_PERSON_KINDS,
  RECITER_PERSON_KIND,
  ratingLine,
  rpmProposalLine,
  type OrcidNotInScholarsFilter,
  type OrcidNotInScholarsDecided,
  type OrcidNotInScholarsList,
  type OrcidNotInScholarsRow,
} from "@/lib/edit/orcid-not-in-scholars";
import { cn } from "@/lib/utils";

const TH = cn(EYEBROW, "px-3 py-2 text-left text-[11px] font-medium first:pl-4 last:pr-4");
const TD = "px-3 py-2.5 align-top first:pl-4 last:pr-4";

const BAND_TONE: Record<(typeof ORCID_PERSON_BANDS)[number], string> = {
  strong: "border-apollo-green-tint-border bg-apollo-green-tint text-apollo-green-foreground",
  moderate: "border-apollo-amber-tint-border bg-apollo-amber-tint text-apollo-amber",
  weak: "border-apollo-border-strong bg-apollo-rail text-muted-foreground",
};

/** The route's refusals, in the librarian's words. */
const REFUSED: Record<string, string> = {
  held_by_other: "This iD is on file for someone else. Look it up to see who.",
  on_linked_record: "This iD is on file for someone else. Look it up to see who.",
  competing: "Rule out this person's other iDs first.",
  on_file_differs: "Another iD is already on file for this person.",
  already_on_file: "This iD is already on file for this person.",
  dismissed: "This iD was already ruled out for this person.",
  not_in_queue: "This pair is no longer on the list. Reload the page.",
  undo_expired: "Too late to undo here.",
  not_bulk_eligible: "This can't be confirmed in bulk any more. Decide it here.",
};

type Kind = OrcidNotInScholarsDecided["kind"];

/** How many iDs fit one person, and which of them a later row is. */
const COUNT_WORD = ["", "", "Two", "Three", "Four", "Five", "Six"];
const ORDINAL = ["", "second", "third", "fourth", "fifth", "sixth"];

function Pills<K extends string>({
  label,
  options,
  value,
  onPick,
  testId,
}: {
  label: string;
  options: ReadonlyArray<{ key: K | null; label: string; n: number }>;
  value: K | null;
  onPick: (k: K | null) => void;
  testId: string;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={label}>
      <span className={cn(EYEBROW, "min-w-[52px] text-[11px] font-medium")}>{label}</span>
      {options.map((o) => (
        <button
          key={o.key ?? "all"}
          type="button"
          aria-pressed={value === o.key}
          onClick={() => onPick(o.key)}
          className={cn(
            "bg-apollo-surface inline-flex gap-1.5 rounded-full border px-3 py-1 text-[12.5px]",
            value === o.key ? "border-foreground font-medium" : "border-apollo-border-strong",
          )}
          data-testid={`${testId}-${o.key ?? "all"}`}
        >
          {o.label}
          <span className="text-muted-foreground font-normal tabular-nums">{fmt(o.n)}</span>
        </button>
      ))}
    </div>
  );
}

function SharedPapers({ rating }: { rating: NonNullable<OrcidNotInScholarsRow["rating"]> }) {
  const { shared, papers } = rating;
  return (
    <details data-testid="orcid-nis-papers">
      <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">
        <span className={cn(LINK, "tabular-nums")}>
          {fmt(shared)} shared {shared === 1 ? "paper" : "papers"}
        </span>
      </summary>
      <ol className="text-muted-foreground m-0 mt-1.5 flex list-none flex-col gap-1.5 p-0 text-[12px]">
        {papers.map((p) => (
          <li key={p.pmid}>
            <a
              href={`https://pubmed.ncbi.nlm.nih.gov/${p.pmid}/`}
              target="_blank"
              rel="noreferrer"
              className={LINK}
            >
              {p.title ? <PubTitle value={p.title} /> : `PMID ${p.pmid}`}
            </a>
            {[p.journal, p.year].filter(Boolean).map((x) => ` · ${x}`).join("")}
          </li>
        ))}
        {papers.length < shared ? (
          <li>
            The first {fmt(papers.length)} of {fmt(shared)} are kept here.
          </li>
        ) : null}
      </ol>
    </details>
  );
}

/** The rating, and what it rests on. `grouped`: the heading above already says
 *  the person's iDs compete. */
function Evidence({ r, grouped }: { r: OrcidNotInScholarsRow; grouped: boolean }) {
  const { rating } = r;
  const line = rating ? ratingLine(rating.line) : null;
  return (
    <div className="flex flex-col items-start gap-1">
      {rating ? (
        <span
          className={cn(CHIP, "border text-[11px]", BAND_TONE[rating.band])}
          data-testid="orcid-nis-band"
        >
          {ORCID_PERSON_BAND_LABEL[rating.band]}
        </span>
      ) : (
        <>
          <span className={cn(CHIP, "border text-[11px]", BAND_TONE.weak)}>
            {r.kind === RECITER_PERSON_KIND ? "From Publication Manager" : "Not rated yet"}
          </span>
          {r.kind === RECITER_PERSON_KIND ? null : (
            <span className="text-muted-foreground text-[12px]">
              Matched by name. The next weekly run rates it.
            </span>
          )}
        </>
      )}
      {r.rpm ? (
        <span className="text-[12px]" data-testid="orcid-nis-rpm">
          {rpmProposalLine(r.rpm)}
        </span>
      ) : null}
      {line ? <span>{line}</span> : null}
      {rating && rating.shared > 0 ? <SharedPapers rating={rating} /> : null}
      {rating && !line && rating.shared === 0 ? (
        <span>Name only. No shared papers, and no matching department or dates.</span>
      ) : null}
      {r.givenAgrees === "initial" && r.kind !== RECITER_PERSON_KIND ? (
        <span className="text-apollo-amber text-[12px]">Only an initial agrees with our name.</span>
      ) : null}
      {rating?.rival && !(grouped && rating.rival === "id") ? (
        <span className="text-apollo-amber text-[12px]">
          {rating.rival === "person"
            ? "This iD fits another former person just as well."
            : rating.rival === "namesake"
              ? "Someone else at Weill Cornell has this name, and only the dates match."
              : "Another iD fits this person just as well."}
        </span>
      ) : null}
      {r.alsoFor.map((a, i) => (
        <span key={i} className="text-apollo-amber text-[12px]" data-testid="orcid-nis-also">
          Also rated Strong for {a.name ?? "someone"}
          {a.cwid ? (
            <>
              {" "}
              <span className={MONO}>{a.cwid}</span>
            </>
          ) : null}
          , who has an active profile.
        </span>
      ))}
    </div>
  );
}

export function OrcidNotInScholarsView({
  focus = null,
  decide = false,
  bulk = false,
  readOnly = false,
}: {
  /** The look-up (`ORCID_LOOKUP`) asks for one person: show only their rows,
   *  under no other filter. A new object on every ask. */
  focus?: { cwid: string } | null;
  /** Confirm and Not them (`ORCID_NOT_IN_SCHOLARS_DECIDE`, not View as): a librarian, or a unit administrator for the people their units reach. */
  decide?: boolean;
  /** Confirm the ticked Strong matches together: superusers only, as the route is. */
  bulk?: boolean;
  /** View as: the queue's own note already says nothing can be decided here. */
  readOnly?: boolean;
} = {}) {
  /** Decisions made on this visit, by pair: null once undone. */
  const [mine, setMine] = useState<Record<string, Kind | null>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [refused, setRefused] = useState<Record<string, string>>({});
  const [list, setList] = useState<OrcidNotInScholarsList | "error" | null>(null);
  const [filter, setFilter] = useState<OrcidNotInScholarsFilter>({ kind: null, band: null });
  /** The one person shown; null = everyone. */
  const [person, setPerson] = useState<string | null>(null);
  /** Pairs ticked for the bulk confirm. Cleared when the filters change. */
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  /** The bar's line while a bulk confirm runs and after it. */
  const [bulkNote, setBulkNote] = useState<string | null>(null);
  /** What the last bulk confirm saved, for its Undo. */
  const [bulkDone, setBulkDone] = useState<OrcidNotInScholarsRow[]>([]);
  const pickFilter = (f: Partial<OrcidNotInScholarsFilter>) => {
    setFilter((x) => ({ ...x, ...f }));
    setTicked(new Set());
  };
  useEffect(() => {
    if (!focus) return;
    setTicked(new Set());
    setFilter({ kind: null, band: null });
    setPerson(focus.cwid);
  }, [focus]);

  useEffect(() => {
    let live = true;
    fetch("/api/edit/orcid-queue/not-in-scholars")
      .then(async (res) => {
        const v = res.ok ? ((await res.json()) as OrcidNotInScholarsList) : "error";
        if (live) setList(v);
      })
      .catch(() => live && setList("error"));
    return () => {
      live = false;
    };
  }, []);

  const pk = (r: OrcidNotInScholarsRow) => `${r.cwid}|${r.orcid}`;
  /** A pair's decision as it stands now. */
  const now = (r: OrcidNotInScholarsRow): Kind | null =>
    pk(r) in mine ? mine[pk(r)]! : (r.decided?.kind ?? null);
  const rows = useMemo(
    () =>
      list && list !== "error"
        ? // Decided before this visit: done, not listed.
          list.rows.filter((r) => !r.decided || `${r.cwid}|${r.orcid}` in mine)
        : [],
    [list, mine],
  );
  /** The person's iDs still open, which compete for a Confirm. */
  const openOf = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of rows) if (now(r) === null) m.set(r.cwid, (m.get(r.cwid) ?? 0) + 1);
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);

  async function send(r: OrcidNotInScholarsRow, decision: string, after: Kind | null) {
    const k = pk(r);
    setBusy(k);
    setRefused((x) => ({ ...x, [k]: "" }));
    try {
      const res = await fetch("/api/edit/orcid-queue/not-in-scholars/decide", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cwid: r.cwid, orcid: r.orcid, decision }),
      });
      if (res.ok) setMine((m) => ({ ...m, [k]: after }));
      else {
        const code = ((await res.json().catch(() => ({}))) as { error?: string }).error ?? "";
        setRefused((x) => ({ ...x, [k]: REFUSED[code] ?? "That didn't save. Try again." }));
      }
    } catch {
      setRefused((x) => ({ ...x, [k]: "That didn't save. Try again." }));
    } finally {
      setBusy(null);
    }
  }
  async function sendBulk(targets: OrcidNotInScholarsRow[], undo: boolean) {
    setBusy("bulk");
    setBulkDone([]);
    const saved: OrcidNotInScholarsRow[] = [];
    let refusals = 0;
    let stopped: string | null = null;
    for (let i = 0; i < targets.length && !stopped; i += ORCID_BULK_MAX) {
      const chunk = targets.slice(i, i + ORCID_BULK_MAX);
      setBulkNote(
        `${undo ? "Undoing" : "Confirming"} ${fmt(i + chunk.length)} of ${fmt(targets.length)}…`,
      );
      const res = await postBatch<{ cwid: string; orcid: string; ok: boolean; code?: string }>(
        "/api/edit/orcid-queue/not-in-scholars/bulk-confirm",
        {
          pairs: chunk.map((r) => ({ cwid: r.cwid, orcid: r.orcid })),
          ...(undo ? { undo: true } : {}),
        },
      );
      if (!res.ok) {
        stopped = "It stopped partway. Reload the page to see what was saved.";
        break;
      }
      const resultOf = new Map(res.results.map((x) => [`${x.cwid}|${x.orcid}`, x]));
      const ok = chunk.filter((r) => resultOf.get(pk(r))?.ok);
      const not = chunk.filter((r) => !resultOf.get(pk(r))?.ok);
      saved.push(...ok);
      refusals += not.length;
      setMine((m) => ({
        ...m,
        ...Object.fromEntries(ok.map((r) => [pk(r), undo ? null : ("confirmed" as const)])),
      }));
      setRefused((x) => ({
        ...x,
        ...Object.fromEntries([
          ...ok.map((r) => [pk(r), ""]),
          ...not.map((r) => [
            pk(r),
            REFUSED[resultOf.get(pk(r))?.code ?? ""] ?? "That didn't save. Try again.",
          ]),
        ]),
      }));
    }
    setTicked(new Set());
    setBulkDone(undo ? [] : saved);
    setBulkNote(
      [
        `${fmt(saved.length)} ${undo ? "undone" : "confirmed"}.`,
        refusals > 0 ? `${fmt(refusals)} not saved: each row says why.` : null,
        stopped,
      ]
        .filter(Boolean)
        .join(" "),
    );
    setBusy(null);
  }
  /** How many iDs each person has in the whole list, whatever the filters show. */
  const idsOf = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of rows) m.set(r.cwid, (m.get(r.cwid) ?? 0) + 1);
    return m;
  }, [rows]);
  /** One entry per person, in the order of their best row; their rows stay together. */
  const groups = useMemo(() => {
    const m = new Map<string, OrcidNotInScholarsRow[]>();
    for (const r of rows
      .filter((r) => !person || r.cwid === person)
      .filter((r) => matchesNotInScholarsFilter(r, filter))
      .sort(compareNotInScholars))
      m.set(r.cwid, [...(m.get(r.cwid) ?? []), r]);
    return [...m.values()];
  }, [rows, filter, person]);
  /** Matches under these picks: what a pill would show. */
  const count = (f: OrcidNotInScholarsFilter) =>
    rows.filter((r) => matchesNotInScholarsFilter(r, f)).length;
  const shown = groups.reduce((n, g) => n + g.length, 0);
  const tickable = bulk
    ? groups
        .flat()
        .filter((r) => now(r) === null && openOf.get(r.cwid) === 1 && bulkReadyNotInScholars(r))
    : [];
  const tickableKeys = new Set(tickable.map(pk));
  const picked = tickable.filter((r) => ticked.has(pk(r)));
  const cols = 3 + (decide ? 1 : 0) + (bulk ? 1 : 0);

  return (
    <div className="flex flex-col gap-3.5" data-testid="orcid-nis">
      <p className="text-muted-foreground m-0 max-w-[86ch] text-[13.5px]">
        People who have left Weill Cornell, and alumni, who have no Scholars profile. Each ORCID
        record fits the person by name, then is rated on shared papers and on the department and
        dates it lists
        {rows.some((r) => r.kind === RECITER_PERSON_KIND)
          ? ", except those a Publication Manager curator sent from a paper's byline"
          : ""}
        .{" "}
        {readOnly && !decide ? null : (
          <span data-testid="orcid-nis-read-only">
            {decide
              ? "A confirmed iD is kept for reporting and is never shown on a public page."
              : "This list is read-only for now: nothing here can be confirmed or ruled out yet."}
          </span>
        )}
      </p>

      <div className="flex flex-col gap-2">
        <Pills
          label="Rating"
          testId="orcid-nis-band"
          value={filter.band}
          onPick={(band) => pickFilter({ band })}
          options={[null, ...ORCID_PERSON_BANDS].map((band) => ({
            key: band,
            label: band ? ORCID_PERSON_BAND_LABEL[band] : "All",
            n: count({ ...filter, band }),
          }))}
        />
        <Pills
          label="Who"
          testId="orcid-nis-who"
          value={filter.kind}
          onPick={(kind) => pickFilter({ kind })}
          options={[null, ...ORCID_PERSON_KINDS]
            // Sent from Publication Manager: a pill only when the list has such a row.
            .filter((k) => k !== RECITER_PERSON_KIND || rows.some((r) => r.kind === k))
            .map((kind) => ({
              key: kind,
              label: kind ? ORCID_PERSON_KIND_GROUP_LABEL[kind] : "Everyone",
              n: count({ ...filter, kind }),
            }))}
        />
      </div>

      {person ? (
        <p className="m-0 text-[13px]" data-testid="orcid-nis-person">
          Showing {rows.find((r) => r.cwid === person)?.name ?? "one person"}{" "}
          <span className={cn(MONO, "text-muted-foreground")}>{person}</span>
          {" · "}
          <button
            type="button"
            onClick={() => {
              setPerson(null);
              setTicked(new Set());
            }}
            className={LINK}
            data-testid="orcid-nis-person-clear"
          >
            Show everyone
          </button>
        </p>
      ) : null}

      <div className={cn(CARD, "overflow-x-auto")}>
        {bulk && rows.length > 0 ? (
          <div
            className="border-apollo-border bg-apollo-rail flex flex-wrap items-center gap-3 border-b px-4 py-2 text-[13px]"
            role="status"
            data-testid="orcid-nis-bulk"
          >
            {busy === "bulk" ? (
              <span>{bulkNote}</span>
            ) : picked.length > 0 ? (
              <>
                <span className="font-semibold">
                  {fmt(picked.length)} Strong {picked.length === 1 ? "match" : "matches"} selected
                </span>
                <Button
                  type="button"
                  size="sm"
                  disabled={busy !== null}
                  onClick={() => sendBulk(picked, false)}
                  className="bg-apollo-maroon hover:bg-apollo-maroon-press text-[13px] text-white"
                  data-testid="orcid-nis-bulk-confirm"
                >
                  Confirm {fmt(picked.length)}
                </Button>
                <button type="button" onClick={() => setTicked(new Set())} className={LINK}>
                  Clear
                </button>
              </>
            ) : (
              <>
                {bulkNote ? <span>{bulkNote}</span> : null}
                {bulkDone.length > 0 ? (
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => sendBulk(bulkDone, true)}
                    className={LINK}
                    data-testid="orcid-nis-bulk-undo"
                  >
                    Undo all {fmt(bulkDone.length)}
                  </button>
                ) : null}
                <span className="text-muted-foreground">
                  {tickable.length > 0
                    ? `${fmt(tickable.length)} Strong ${tickable.length === 1 ? "match" : "matches"} can be confirmed in bulk. Tick the box at the top to select them all.`
                    : "Only Strong matches can be confirmed in bulk."}
                </span>
              </>
            )}
          </div>
        ) : null}
        <table className="w-full border-collapse text-[13px]" aria-label="Former and alumni">
          <thead className="bg-apollo-rail">
            <tr>
              {bulk ? (
                <th scope="col" className={cn(TH, "w-9")}>
                  <input
                    type="checkbox"
                    aria-label="Select every Strong match shown"
                    disabled={busy !== null || tickable.length === 0}
                    checked={tickable.length > 0 && picked.length === tickable.length}
                    ref={(el) => {
                      if (el) el.indeterminate = picked.length > 0 && picked.length < tickable.length;
                    }}
                    onChange={(e) => setTicked(new Set(e.target.checked ? tickableKeys : []))}
                    data-testid="orcid-nis-tick-all"
                  />
                </th>
              ) : null}
              <th scope="col" className={cn(TH, "w-[27%]")}>
                Person
              </th>
              <th scope="col" className={TH}>
                Evidence
              </th>
              <th scope="col" className={cn(TH, "w-[22%]")}>
                ORCID record
              </th>
              {decide ? (
                <th scope="col" className={cn(TH, "w-[16%]")}>
                  Decision
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => {
              const ids = decide ? (openOf.get(g[0].cwid) ?? 0) : (idsOf.get(g[0].cwid) ?? 1);
              return (
                <Fragment key={g[0].cwid}>
                  {ids > 1 ? (
                    <tr
                      className="border-apollo-amber-tint-border bg-apollo-amber-tint border-t"
                      data-testid="orcid-nis-group"
                    >
                      <td colSpan={cols} className="px-4 py-1.5">
                        <span className="font-semibold">
                          {COUNT_WORD[ids] ?? fmt(ids)} iDs fit{" "}
                          {g[0].name ?? (
                            <>
                              <span className={MONO}>{g[0].cwid}</span> (no name on file)
                            </>
                          )}
                          .
                        </span>{" "}
                        They compete, so {ids === 2 ? "neither" : "none"} can be confirmed until
                        one is ruled out.
                      </td>
                    </tr>
                  ) : null}
                  {g.map((r, i) => (
                      <tr
                        key={r.orcid}
                        className={cn(
                          "border-apollo-border border-t",
                          ids > 1 && "bg-apollo-amber-tint/40",
                        )}
                        data-testid="orcid-nis-row"
                      >
                        {bulk ? (
                          <td className={TD}>
                            {tickableKeys.has(pk(r)) ? (
                              <input
                                type="checkbox"
                                aria-label={`Select ${r.name ?? r.cwid}`}
                                disabled={busy !== null}
                                checked={ticked.has(pk(r))}
                                onChange={(e) => {
                                  const next = new Set(ticked);
                                  if (e.target.checked) next.add(pk(r));
                                  else next.delete(pk(r));
                                  setTicked(next);
                                }}
                                data-testid="orcid-nis-tick"
                              />
                            ) : null}
                          </td>
                        ) : null}
                        <td className={TD}>
                          {i === 0 ? (
                            <>
                              <span className="block text-[14px]">
                                {r.name ?? <span className="text-muted-foreground">Name not on file</span>}{" "}
                                <span className={cn(MONO, "text-muted-foreground text-[11.5px]")}>
                                  {r.cwid}
                                </span>
                              </span>
                              <span className="text-muted-foreground block text-[12px]">{notInScholarsWhoLine(r)}</span>
                            </>
                          ) : (
                            <span className="text-muted-foreground text-[12px]">
                              Same person, {ORDINAL[i] ?? "another"} iD
                            </span>
                          )}
                        </td>
                        <td className={TD}>
                          <Evidence r={r} grouped={ids > 1} />
                        </td>
                        <td className={TD}>
                          <span className="block whitespace-nowrap">
                            <span className={cn(MONO, "text-[12.5px]")}>{r.orcid}</span>{" "}
                            <a
                              href={`${ORCID_URL_PREFIX}${r.orcid}`}
                              target="_blank"
                              rel="noreferrer"
                              className={LINK}
                              aria-label={`ORCID record ${r.orcid} (opens in a new tab)`}
                            >
                              ↗
                            </a>
                          </span>
                          <span className="block text-[12px]">
                            {r.orcidName ?? (
                              <span className="text-muted-foreground">No name on the record</span>
                            )}
                          </span>
                        </td>
                        {decide ? (
                          <td className={TD} data-testid="orcid-nis-decision">
                            {now(r) === null ? (
                              <span className="flex flex-wrap gap-1.5">
                                <Button
                                  type="button"
                                  size="sm"
                                  disabled={busy !== null || ids > 1}
                                  title={ids > 1 ? "Rule out this person's other iDs first" : undefined}
                                  onClick={() => send(r, "confirm", "confirmed")}
                                  className="bg-apollo-maroon hover:bg-apollo-maroon-press text-[13px] text-white"
                                  data-testid="orcid-nis-confirm"
                                >
                                  Confirm
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={busy !== null}
                                  onClick={() => send(r, "dismiss", "dismissed")}
                                  className="text-destructive hover:bg-apollo-red-tint hover:text-destructive border-apollo-red-tint-border text-[13px] font-normal"
                                  data-testid="orcid-nis-dismiss"
                                >
                                  Not them
                                </Button>
                              </span>
                            ) : (
                              <span className="text-[12.5px]">
                                {now(r) === "confirmed" ? "Confirmed" : "Not them"}
                                {pk(r) in mine ? (
                                  <>
                                    {" · "}
                                    <button
                                      type="button"
                                      disabled={busy !== null}
                                      onClick={() =>
                                        send(r, now(r) === "confirmed" ? "undo_confirm" : "undo_dismiss", null)
                                      }
                                      className={LINK}
                                      data-testid="orcid-nis-undo"
                                    >
                                      Undo
                                    </button>
                                  </>
                                ) : null}
                              </span>
                            )}
                            {refused[pk(r)] ? (
                              <span className="text-destructive mt-1 block text-[12px]" role="alert">
                                {refused[pk(r)]}
                              </span>
                            ) : null}
                          </td>
                        ) : null}
                      </tr>
                  ))}
                </Fragment>
              );
            })}
          </tbody>
        </table>
        <div
          className="text-muted-foreground border-apollo-border border-t px-4 py-2.5 text-[13px]"
          role="status"
          data-testid="orcid-nis-status"
        >
          {list === null
            ? "Loading…"
            : list === "error"
              ? "We couldn't load this list. Reload the page to try again."
              : rows.length === 0
                ? "No records yet. The weekly registry sweep fills this list."
                : (
                    <>
                      {fmt(shown)} {shown === 1 ? "match" : "matches"}
                      {shown < rows.length ? ` of ${fmt(rows.length)}` : ""}, Strong first, then most
                      shared papers
                    </>
                  )}
        </div>
      </div>
    </div>
  );
}
