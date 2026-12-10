"use client";

/**
 * The ORCID queue's Not in Scholars view (mode "Not in Scholars"): ORCID records
 * name-matched to one former trainee or former scholar who has no Scholars
 * profile. With `decide` (`ORCID_NOT_IN_SCHOLARS_DECIDE`, a librarian or unit admin), each row
 * has Confirm and Not them, and Undo for 15 minutes after
 * (`POST /api/edit/orcid-queue/not-in-scholars/decide`). A row decided before
 * this visit is not listed; one decided during it stays, with its Undo.
 *
 * Every row loads once (`GET /api/edit/orcid-queue/not-in-scholars`, a few
 * hundred); the Who and Given name filters, the sort (most papers with a mentor
 * first) and the grouping of one person's several iDs run here. Initial-only
 * matches are hidden until asked for. Imports only the pure
 * `@/lib/edit/orcid-not-in-scholars`.
 */
import { Fragment, useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { CARD, CHIP, EYEBROW, fmt, LINK, MONO } from "@/components/edit/orcid-queue/shared";
import { PubTitle } from "@/components/publication/pub-html";
import { ORCID_URL_PREFIX } from "@/lib/edit/orcid";
import {
  compareNotInScholars,
  matchesNotInScholarsFilter,
  notInScholarsWhoLine,
  ORCID_PERSON_KIND_GROUP_LABEL,
  ORCID_PERSON_KINDS,
  RECITER_PERSON_KIND,
  rpmProposalLine,
  type OrcidGivenAgrees,
  type OrcidNotInScholarsDecided,
  type OrcidNotInScholarsList,
  type OrcidNotInScholarsRow,
  type OrcidPersonKind,
} from "@/lib/edit/orcid-not-in-scholars";
import { cn } from "@/lib/utils";

const TH = cn(EYEBROW, "px-3 py-2 text-left text-[11px] font-medium first:pl-4 last:pr-4");
const TD = "px-3 py-2.5 align-top first:pl-4 last:pr-4";

const GIVEN_TAG: Record<OrcidGivenAgrees, { label: string; tone: string }> = {
  full: {
    label: "full name",
    tone: "border-apollo-slate-tint-border bg-apollo-slate-tint text-apollo-slate",
  },
  initial: {
    label: "initial only",
    tone: "border-apollo-amber-tint-border bg-apollo-amber-tint text-apollo-amber",
  },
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
};

type Kind = OrcidNotInScholarsDecided["kind"];

/** How many iDs fit one person, and which of them a later row is. */
const COUNT_WORD = ["", "", "Two", "Three", "Four", "Five", "Six"];
const ORDINAL = ["", "second", "third", "fourth", "fifth", "sixth"];

function MentorPapers({ r }: { r: OrcidNotInScholarsRow }) {
  if (r.copubs === 0) return <span className="text-muted-foreground">None</span>;
  const mentor = r.mentor ? (
    <>
      {" with "}
      {r.mentor.name ?? (
        <>
          a mentor (<span className={MONO}>{r.mentor.cwid}</span>, no name on file)
        </>
      )}
    </>
  ) : null;
  // No list on file for this pair: the count stands alone.
  if (r.papers.length === 0)
    return (
      <span>
        <span className="font-semibold tabular-nums">{fmt(r.copubs)}</span>
        {mentor}
      </span>
    );
  return (
    <details data-testid="orcid-nis-papers">
      <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">
        <span className={cn(LINK, "font-semibold tabular-nums")} title="Show the papers">
          {fmt(r.copubs)}
        </span>
        {mentor}
      </summary>
      <ol className="text-muted-foreground m-0 mt-1.5 flex list-none flex-col gap-1.5 p-0 text-[12px]">
        {r.papers.map((p) => (
          <li key={p.pmid}>
            {/^\d+$/.test(p.pmid) ? (
              <a
                href={`https://pubmed.ncbi.nlm.nih.gov/${p.pmid}/`}
                target="_blank"
                rel="noreferrer"
                className={LINK}
              >
                <PubTitle value={p.title} />
              </a>
            ) : (
              <span className="text-foreground">
                <PubTitle value={p.title} />
              </span>
            )}
            {[p.journal, p.year].filter(Boolean).map((x) => ` · ${x}`).join("")}
          </li>
        ))}
        {r.papers.length < r.copubs ? (
          <li>Only the {fmt(r.papers.length)} most recent are on file here.</li>
        ) : null}
      </ol>
    </details>
  );
}

export function OrcidNotInScholarsView({
  focus = null,
  decide = false,
  readOnly = false,
}: {
  /** The look-up (`ORCID_LOOKUP`) asks for one person: show only their rows,
   *  under no other filter. A new object on every ask. */
  focus?: { cwid: string } | null;
  /** Confirm and Not them (`ORCID_NOT_IN_SCHOLARS_DECIDE`, not View as): a librarian, or a unit administrator for the people their units reach. */
  decide?: boolean;
  /** View as: the queue's own note already says nothing can be decided here. */
  readOnly?: boolean;
} = {}) {
  /** Decisions made on this visit, by pair: null once undone. */
  const [mine, setMine] = useState<Record<string, Kind | null>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [refused, setRefused] = useState<Record<string, string>>({});
  const [list, setList] = useState<OrcidNotInScholarsList | "error" | null>(null);
  const [kind, setKind] = useState<OrcidPersonKind | null>(null);
  // Null is "Any". Initial-only matches start hidden.
  const [given, setGiven] = useState<OrcidGivenAgrees | null>("full");
  /** The one person shown; null = everyone. */
  const [person, setPerson] = useState<string | null>(null);
  useEffect(() => {
    if (!focus) return;
    setKind(null);
    // An initial-only match would otherwise open to an empty table.
    setGiven(null);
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
      .filter((r) => matchesNotInScholarsFilter(r, { kind, given }))
      .sort(compareNotInScholars))
      m.set(r.cwid, [...(m.get(r.cwid) ?? []), r]);
    return [...m.values()];
  }, [rows, kind, given, person]);
  /** People the Given name filter lets through, for one Who pill or for all. */
  const people = (k: OrcidPersonKind | null) =>
    new Set(
      rows
        .filter((r) => matchesNotInScholarsFilter(r, { kind: k, given }))
        .map((r) => r.cwid),
    ).size;
  const hiddenInitial =
    given === "full"
      ? rows.filter((r) => matchesNotInScholarsFilter(r, { kind, given: "initial" })).length
      : 0;

  return (
    <div className="flex flex-col gap-3.5" data-testid="orcid-nis">
      <p className="text-muted-foreground m-0 max-w-[86ch] text-[13.5px]">
        ORCID records that name Weill Cornell and fit one former trainee or former scholar who has
        no Scholars profile. Each was matched by name alone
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

      <div className="flex flex-wrap items-center gap-2">
        <span className={cn(EYEBROW, "text-[11px] font-medium")}>Who</span>
        {([null, ...ORCID_PERSON_KINDS] as const)
          // Sent from Publication Manager: a pill only when the list has such a row.
          .filter((k) => k !== RECITER_PERSON_KIND || rows.some((r) => r.kind === k))
          .map((k) => (
          <button
            key={k ?? "all"}
            type="button"
            aria-pressed={kind === k}
            onClick={() => setKind(k)}
            className={cn(
              "bg-apollo-surface inline-flex gap-1.5 rounded-full border px-3 py-1 text-[12.5px]",
              kind === k ? "border-foreground font-medium" : "border-apollo-border-strong",
            )}
            data-testid={`orcid-nis-who-${k ?? "all"}`}
          >
            {k ? ORCID_PERSON_KIND_GROUP_LABEL[k] : "Everyone"}
            <span className="text-muted-foreground font-normal tabular-nums">
              {fmt(people(k))}
            </span>
          </button>
        ))}
        <span aria-hidden className="bg-apollo-border-strong mx-1 h-[22px] w-px" />
        <label className="inline-flex items-center gap-1.5 text-[13px]">
          Given name
          <select
            value={given ?? ""}
            onChange={(e) => setGiven((e.target.value || null) as OrcidGivenAgrees | null)}
            className="border-apollo-border-strong bg-apollo-surface rounded-lg border px-2 py-1 text-[13px]"
            data-testid="orcid-nis-given"
          >
            <option value="full">Full name</option>
            <option value="initial">Initial only</option>
            <option value="">Any</option>
          </select>
        </label>
        <span className="flex-1" />
        <span className="text-muted-foreground text-[13px]">Sort: most papers with a mentor</span>
      </div>

      {person ? (
        <p className="m-0 text-[13px]" data-testid="orcid-nis-person">
          Showing {rows.find((r) => r.cwid === person)?.name ?? "one person"}{" "}
          <span className={cn(MONO, "text-muted-foreground")}>{person}</span>
          {" · "}
          <button
            type="button"
            onClick={() => setPerson(null)}
            className={LINK}
            data-testid="orcid-nis-person-clear"
          >
            Show everyone
          </button>
        </p>
      ) : null}

      <div className={cn(CARD, "overflow-x-auto")}>
        <table className="w-full border-collapse text-[13px]" aria-label="People not in Scholars">
          <thead className="bg-apollo-rail">
            <tr>
              <th scope="col" className={cn(TH, "w-[23%]")}>
                Person
              </th>
              <th scope="col" className={cn(TH, "w-[20%]")}>
                Papers with a mentor
              </th>
              <th scope="col" className={cn(TH, "w-[21%]")}>
                ORCID record
              </th>
              <th scope="col" className={TH}>
                Institutions on the record
              </th>
              <th scope="col" className={cn(TH, "w-[17%]")}>
                Evidence
              </th>
              {decide ? (
                <th scope="col" className={cn(TH, "w-[13%]")}>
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
                      <td colSpan={decide ? 6 : 5} className="px-4 py-1.5">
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
                          <MentorPapers r={r} />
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
                            {r.orcidName ? (
                              <>
                                {r.orcidName}{" "}
                                {/* A curator sent it: matched by hand, so no name-match tag. */}
                                {r.kind === RECITER_PERSON_KIND ? null : (
                                  <span
                                    className={cn(CHIP, "border text-[11px]", GIVEN_TAG[r.givenAgrees].tone)}
                                  >
                                    {GIVEN_TAG[r.givenAgrees].label}
                                  </span>
                                )}
                              </>
                            ) : (
                              // No kept name to show, so no tag about how it matched either.
                              <span className="text-muted-foreground">No name on the record</span>
                            )}
                          </span>
                        </td>
                        <td className={cn(TD, "text-[12.5px]")}>
                          {r.institutions.length > 0 ? (
                            <>
                              {r.institutions.slice(0, 3).join("; ")}
                              {r.institutions.length > 3 ? (
                                <details className="mt-0.5">
                                  <summary className={cn(LINK, "cursor-pointer")}>
                                    {fmt(r.institutions.length - 3)} more
                                  </summary>
                                  {r.institutions.slice(3).join("; ")}
                                </details>
                              ) : null}
                            </>
                          ) : (
                            <span className="text-muted-foreground">None listed</span>
                          )}
                        </td>
                        <td className={TD}>
                          <span className={cn(CHIP, "border-apollo-border bg-apollo-rail border text-[11px]")}>
                            {r.kind === RECITER_PERSON_KIND ? "From Publication Manager" : "Name only"}
                          </span>
                          {r.rpm ? (
                            <span className="mt-0.5 block text-[12px]" data-testid="orcid-nis-rpm">
                              {rpmProposalLine(r.rpm)}
                            </span>
                          ) : null}
                          <span className="text-muted-foreground mt-0.5 block text-[12px]">
                            Not rated until its works are read.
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
                      {fmt(groups.length)} {groups.length === 1 ? "person" : "people"} of{" "}
                      {fmt(idsOf.size)} shown
                      {hiddenInitial > 0 ? (
                        <>
                          {" · "}
                          {fmt(hiddenInitial)}{" "}
                          {hiddenInitial === 1
                            ? "initial-only match is hidden."
                            : "initial-only matches are hidden."}{" "}
                          <button
                            type="button"
                            onClick={() => setGiven(null)}
                            className={LINK}
                            data-testid="orcid-nis-show-initial"
                          >
                            Show them
                          </button>
                        </>
                      ) : null}
                    </>
                  )}
        </div>
      </div>
    </div>
  );
}
