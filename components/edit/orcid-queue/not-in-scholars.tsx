"use client";

/**
 * The ORCID queue's Not in Scholars view (mode "Not in Scholars"): ORCID records
 * name-matched to one former trainee or former scholar who has no Scholars
 * profile. A read-only table: nothing here can be confirmed or ruled out yet.
 *
 * Every row loads once (`GET /api/edit/orcid-queue/not-in-scholars`, a few
 * hundred); the Who and Given name filters and the sort (most papers with a
 * mentor first) run here. Imports only the pure `@/lib/edit/orcid-not-in-scholars`.
 */
import { useEffect, useMemo, useState } from "react";

import { CARD, CHIP, EYEBROW, fmt, LINK, MONO } from "@/components/edit/orcid-queue/shared";
import { PubTitle } from "@/components/publication/pub-html";
import { ORCID_URL_PREFIX } from "@/lib/edit/orcid";
import {
  compareNotInScholars,
  matchesNotInScholarsFilter,
  ORCID_PERSON_KIND_GROUP_LABEL,
  ORCID_PERSON_KIND_LABEL,
  ORCID_PERSON_KINDS,
  type OrcidGivenAgrees,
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

/** "PhD alum · Neuroscience · 2019"; an MD alum's year reads "Class of 2018". */
const whoLine = (r: OrcidNotInScholarsRow) =>
  [
    ORCID_PERSON_KIND_LABEL[r.kind] ?? r.kind,
    r.program,
    r.year === null ? null : r.kind === "md_alumnus" ? `Class of ${r.year}` : String(r.year),
  ]
    .filter(Boolean)
    .join(" · ");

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

export function OrcidNotInScholarsView() {
  const [list, setList] = useState<OrcidNotInScholarsList | "error" | null>(null);
  const [kind, setKind] = useState<OrcidPersonKind | null>(null);
  const [given, setGiven] = useState<OrcidGivenAgrees | null>(null);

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

  const rows = useMemo(() => (list && list !== "error" ? list.rows : []), [list]);
  const shown = useMemo(
    () =>
      rows.filter((r) => matchesNotInScholarsFilter(r, { kind, given })).sort(compareNotInScholars),
    [rows, kind, given],
  );

  return (
    <div className="flex flex-col gap-3.5" data-testid="orcid-nis">
      <p className="text-muted-foreground m-0 max-w-[86ch] text-[13.5px]">
        ORCID records that name Weill Cornell and fit one former trainee or former scholar who has
        no Scholars profile. Each was matched by name alone.{" "}
        <span data-testid="orcid-nis-read-only">
          This list is read-only for now: nothing here can be confirmed or ruled out yet.
        </span>
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <span className={cn(EYEBROW, "text-[11px] font-medium")}>Who</span>
        {([null, ...ORCID_PERSON_KINDS] as const).map((k) => (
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
              {fmt(k ? rows.filter((r) => r.kind === k).length : rows.length)}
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
            <option value="">Any</option>
            <option value="full">Full name</option>
            <option value="initial">Initial only</option>
          </select>
        </label>
        <span className="flex-1" />
        <span className="text-muted-foreground text-[13px]">Sort: most papers with a mentor</span>
      </div>

      <div className={cn(CARD, "overflow-x-auto")}>
        <table className="w-full border-collapse text-[13px]" aria-label="People not in Scholars">
          <thead className="bg-apollo-rail">
            <tr>
              <th scope="col" className={cn(TH, "w-[27%]")}>
                Person
              </th>
              <th scope="col" className={cn(TH, "w-[25%]")}>
                Papers with a mentor
              </th>
              <th scope="col" className={cn(TH, "w-[24%]")}>
                ORCID record
              </th>
              <th scope="col" className={TH}>
                Institutions on the record
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr
                key={`${r.cwid}|${r.orcid}`}
                className="border-apollo-border border-t"
                data-testid="orcid-nis-row"
              >
                <td className={TD}>
                  <span className="block text-[14px]">
                    {r.name ?? <span className="text-muted-foreground">Name not on file</span>}{" "}
                    <span className={cn(MONO, "text-muted-foreground text-[11.5px]")}>
                      {r.cwid}
                    </span>
                  </span>
                  <span className="text-muted-foreground block text-[12px]">{whoLine(r)}</span>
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
                        <span
                          className={cn(CHIP, "border text-[11px]", GIVEN_TAG[r.givenAgrees].tone)}
                        >
                          {GIVEN_TAG[r.givenAgrees].label}
                        </span>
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
              </tr>
            ))}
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
                : `${fmt(shown.length)} of ${fmt(rows.length)} shown`}
        </div>
      </div>
    </div>
  );
}
